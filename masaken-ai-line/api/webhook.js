const line = require("@line/bot-sdk");
const { google } = require("googleapis");
const OpenAI = require("openai");

const config = {
  channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN,
  channelSecret: process.env.LINE_CHANNEL_SECRET,
};

const client = new line.messagingApi.MessagingApiClient({
  channelAccessToken: config.channelAccessToken,
});

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

function normalizePrivateKey(key) {
  return (key || "").replace(/\\n/g, "\n");
}

async function appendToSheet(row) {
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: normalizePrivateKey(process.env.GOOGLE_PRIVATE_KEY),
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });

  const sheets = google.sheets({ version: "v4", auth });
  await sheets.spreadsheets.values.append({
    spreadsheetId: process.env.GOOGLE_SHEET_ID,
    range: "A:H",
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [row] },
  });
}

function fallbackParse(text) {
  const tel = text.match(/0\d{1,4}[-ー]?\d{1,4}[-ー]?\d{3,4}/)?.[0] || "";
  let category = "その他";
  if (/営業|売込|提案|案内|人材|保険|リース|電気|広告/.test(text)) category = "営業";
  if (/元請|ゼネコン|見積|現場|工事依頼/.test(text)) category = "元請";
  if (/協力会社|職人|応援|外注/.test(text)) category = "協力会社";

  return {
    category,
    company: "",
    person: "",
    phone: tel,
    content: text,
    summary: text.slice(0, 80),
  };
}

async function aiParse(text) {
  if (!process.env.OPENAI_API_KEY) return fallbackParse(text);

  const prompt = `
あなたは株式会社 昌建（マサケン）の営業電話受付AIです。
次のLINEメッセージを整理してJSONだけで返してください。

分類は「営業」「元請」「協力会社」「材料」「リース」「保険」「その他」から選ぶ。
不明な項目は空文字にする。

JSON形式:
{
  "category": "",
  "company": "",
  "person": "",
  "phone": "",
  "content": "",
  "summary": ""
}

メッセージ:
${text}
`;

  try {
    const res = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: prompt }],
      temperature: 0.1,
    });
    const raw = res.choices[0].message.content.replace(/```json|```/g, "").trim();
    return JSON.parse(raw);
  } catch (e) {
    return fallbackParse(text);
  }
}

async function handleEvent(event) {
  if (event.type !== "message" || event.message.type !== "text") return;

  const text = event.message.text;
  const data = await aiParse(text);
  const now = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });

  await appendToSheet([
    now,
    data.category || "",
    data.company || "",
    data.person || "",
    data.phone || "",
    data.content || "",
    data.summary || "",
    text,
  ]);

  await client.replyMessage({
    replyToken: event.replyToken,
    messages: [{
      type: "text",
      text:
`受付しました。

分類：${data.category || "未分類"}
会社：${data.company || "未入力"}
担当：${data.person || "未入力"}
電話：${data.phone || "未入力"}
内容：${data.summary || data.content || text}

スプレッドシートへ保存しました。`
    }],
  });
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(200).send("マサケンAI営業受付 webhook is running.");
    return;
  }

  try {
    await Promise.all((req.body.events || []).map(handleEvent));
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "server_error" });
  }
};
