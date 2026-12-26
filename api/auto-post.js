export default async function handler(req, res) {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}` && req.query.key !== process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    // 1. Ambil 1 produk berikutnya dari Google Sheets
    const sheetRes = await fetch(`${process.env.GAS_WEBHOOK_URL}?action=next_product`);
    const item = await sheetRes.json();

    if (!item.found) {
      return res.status(200).json({ message: 'Stok produk di sheet DaftarProduk sudah habis terposting.' });
    }

    const formattedPrice = String(item.price).startsWith('Rp')
      ? item.price
      : `Rp${Number(item.price).toLocaleString('id-ID')}`;

    // 2. Generate Caption Telegram via Gemini API
    const prompt = `Buat caption promo Telegram maksimal 3 kalimat singkat dan persuasif dalam Bahasa Indonesia untuk produk: "${item.title}". Harga promo: ${formattedPrice} (Diskon ${item.discount}%). Gunakan tag HTML <b> untuk penekanan dan jangan gunakan tag HTML selain <b>, <i>, atau <s>. Tanpa basa-basi pembuka.`;

    const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
    });
    const geminiData = await geminiRes.json();
    const caption = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || `🔥 <b>${item.title}</b>\nHarga Promo: <b>${formattedPrice}</b> (-${item.discount}%)`;

    // 3. Kirim ke Channel Telegram
    const tgRes = await fetch(`https://api.telegram.org/bot${process.env.TG_BOT_TOKEN}/sendPhoto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: process.env.TG_CHANNEL_ID,
        photo: item.imageUrl,
        caption: caption,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '🛒 Ambil Promo di Shopee', url: item.offerLink }]]
        }
      })
    });
    const tgResult = await tgRes.json();
    if (!tgResult.ok) throw new Error(`Telegram Error: ${tgResult.description}`);

    // 4. Tandai POSTED di DaftarProduk & masukkan ke AntreanVideo
    const itemId = `item_${Date.now()}`;
    await fetch(process.env.GAS_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceRow: item.row,
        itemId,
        title: item.title,
        price: formattedPrice,
        discount: item.discount,
        imageUrl: item.imageUrl,
        offerLink: item.offerLink
      })
    });

    return res.status(200).json({ success: true, posted: item.title });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
