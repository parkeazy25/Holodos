const DB_URL = "https://holodos-a5f72-default-rtdb.europe-west1.firebasedatabase.app";
const BOT_TOKEN = process.env.BOT_TOKEN;

// Определяем, мало ли осталось продукта на обязательной полке
function isLowQuantity(qtyStr) {
  if (!qtyStr) return false;
  const s = qtyStr.toLowerCase().trim();
  const numMatch = s.match(/(\d+(?:[.,]\d+)?)/);
  if (!numMatch) return false;
  const val = parseFloat(numMatch[1].replace(",", "."));

  if (s.includes("шт") || s.includes("уп") || s.includes("пач")) return val <= 2;
  if (s.includes("мл")) return val <= 250;
  if (s.includes("л")) return val <= 0.3;
  if (s.includes("г") && !s.includes("кг")) return val <= 200;
  if (s.includes("кг")) return val <= 0.25;
  return val <= 1;
}

async function run() {
  if (!BOT_TOKEN) throw new Error("BOT_TOKEN is missing");

  const [usersRes, fridgesRes] = await Promise.all([
    fetch(`${DB_URL}/fridge_users.json`),
    fetch(`${DB_URL}/fridges.json`)
  ]);

  const users = (await usersRes.json()) || {};
  const fridges = (await fridgesRes.json()) || {};
  const nowUtc = new Date();

  for (const [chatId, userData] of Object.entries(users)) {
    if (!userData || userData.enabled === false) continue;

    // Вычисляем текущее локальное время пользователя по его часовому поясу
    const tzOffset = typeof userData.tzOffset === "number" ? userData.tzOffset : 3;
    const userLocalNow = new Date(nowUtc.getTime() + tzOffset * 3600000);
    const currentUserHour = userLocalNow.getUTCHours();
    const targetHour = typeof userData.notifyHour === "number" ? userData.notifyHour : 17;
    const todayUserDateStr = userLocalNow.toISOString().slice(0, 10);

    // Если сейчас не тот час, который выбрал пользователь — пропускаем
    if (currentUserHour !== targetHour) continue;
    // Защита от повторной отправки за этот же день
    if (userData.lastNotifiedDate === todayUserDateStr) continue;

    const items = (userData.roomId && fridges[userData.roomId]?.items)
      ? fridges[userData.roomId].items
      : (userData.items || []);

    const shopping = (userData.roomId && fridges[userData.roomId]?.shopping)
      ? fridges[userData.roomId].shopping
      : (userData.shopping || []);

    const lines = [];

    // 1. Проверка постоянных продуктов (закончились или осталось мало)
    if (userData.notifyEssential !== false) {
      const outOfStock = shopping
        .filter(s => !s.done && s.isEssential)
        .map(s => `• <b>${s.name}</b> — закончилось`);

      const runningLow = items
        .filter(i => i.shelf === "essential" && isLowQuantity(i.qty))
        .map(i => `• ${i.emoji || "⭐"} <b>${i.name}</b> — осталось мало (${i.qty})`);

      const essentialAlerts = [...outOfStock, ...runningLow];
      if (essentialAlerts.length) {
        lines.push(`🛒 <b>По дороге домой стоит докупить:</b>\n` + essentialAlerts.join("\n"));
      }
    }

    // 2. Проверка истекающих сроков годности
    if (userData.notifyExpiry !== false) {
      const todayMidnight = new Date(todayUserDateStr + "T00:00:00Z");
      const expiringAlerts = [];

      for (const item of items) {
        if (!item.expiryDate) continue;
        const expMidnight = new Date(item.expiryDate + "T00:00:00Z");
        const diff = Math.round((expMidnight - todayMidnight) / 86400000);

        if (diff === 0) {
          expiringAlerts.push(`• ${item.emoji || "🍽"} <b>${item.name}</b> — сегодня последний день!`);
        } else if (diff === 1) {
          expiringAlerts.push(`• ${item.emoji || "🍽"} <b>${item.name}</b> — истекает завтра`);
        } else if (diff === 2) {
          expiringAlerts.push(`• ${item.emoji || "🍽"} <b>${item.name}</b> — осталось 2 дня`);
        }
      }

      if (expiringAlerts.length) {
        lines.push(`⏳ <b>Скоро испортятся:</b>\n` + expiringAlerts.join("\n"));
      }
    }

    if (!lines.length) continue;

    const fullMessage = `🧊 <b>Напоминание из твоего холодильника:</b>\n\n` + lines.join("\n\n");

    const tgRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: fullMessage,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[
            { text: "🧊 Открыть холодильник", url: "https://t.me/v_holodilnike_bot" }
          ]]
        }
      })
    });

    if (tgRes.ok) {
      await fetch(`${DB_URL}/fridge_users/${chatId}/lastNotifiedDate.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(todayUserDateStr)
      });
    }
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
