import crypto from 'crypto';

export default async function handler(req, res) {
  // Keamanan sederhana agar endpoint tidak dipicu sembarang orang
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}` && req.query.key !== process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    // 1. Ambil produk komisi tinggi / diskon dari Shopee Affiliate Open API
    const timestamp = Math.floor(Date.now() / 1000);
    const query = `query {
      productOfferV2(listType: 0, sortType: 2, page: 1, limit: 10) {
        nodes { itemId productName priceMin priceDiscountRate imageUrl offerLink }
      }
    }`;
    const payload = JSON.stringify({ query });
    const factor = `${process.env.SHOPEE_APP_ID}${timestamp}${payload}${process.env.SHOPEE_SECRET}`;
    const signature = crypto.createHash('sha256').update(factor).digest('hex');

    const shopeeRes = await fetch('https://open-api.affiliate.shopee.co.id/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `SHA256 Credential=${process.env.SHOPEE_APP_ID}, Timestamp=${timestamp}, Signature=${signature}`
      },
      body: payload
    });
    const shopeeData = await shopeeRes.json();
    const products = shopeeData?.data?.productOfferV2?.nodes || [];

    // 2. Pilih 1 produk yang belum pernah diposting (cek ke Google Sheets)
    let selected = null;
    for (const item of products) {
      if (item.priceDiscountRate < 15) continue; // Filter minimal diskon 15%
      const checkRes = await fetch(`${process.env.GAS_WEBHOOK_URL}?action=check&id=${item.itemId}`);
      const { exists } = await checkRes.json();
      if (!exists) {
        selected = item;
        break;
      }
    }

    if (!selected) {
      return res.status(200).json({ message: 'Tidak ada produk baru yang memenuhi kriteria.' });
    }

    const formattedPrice = `Rp${Number(selected.priceMin).toLocaleString('id-ID')}`;

    // 3. Generate Caption HTML Telegram via Gemini API
    const prompt = `Buat caption promo Telegram maksimal 3 kalimat singkat dan persuasif dalam Bahasa Indonesia untuk produk: "${selected.productName}". Harga promo: ${formattedPrice} (Diskon ${selected.priceDiscountRate}%). Gunakan tag HTML <b> untuk penekanan dan jangan gunakan tag HTML selain <b>, <i>, atau <s>. Tanpa basa-basi pembuka.`;
    
    const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
    });
    const geminiData = await geminiRes.json();
    const caption = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || `🔥 <b>${selected.productName}</b>\nHarga Promo: <b>${formattedPrice}</b> (-${selected.priceDiscountRate}%)`;

    // 4. Kirim ke Channel Telegram
    const tgRes = await fetch(`https://api.telegram.org/bot${process.env.TG_BOT_TOKEN}/sendPhoto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: process.env.TG_CHANNEL_ID, // isi dengan "@marketplacepromostt"
        photo: selected.imageUrl,
        caption: caption,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '🛒 Ambil Promo di Shopee', url: selected.offerLink }]]
        }
      })
    });
    const tgResult = await tgRes.json();
    if (!tgResult.ok) throw new Error(`Telegram Error: ${tgResult.description}`);

    // 5. Simpan ke Google Sheets untuk antrean video
    await fetch(process.env.GAS_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: selected.itemId,
        title: selected.productName,
        price: formattedPrice,
        discount: selected.priceDiscountRate,
        imageUrl: selected.imageUrl,
        offerLink: selected.offerLink
      })
    });

    return res.status(200).json({ success: true, posted: selected.productName });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
