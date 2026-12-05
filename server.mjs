// 观澜 Guanlan — zero-dependency Node server.
// Every Zhihu call goes through the official zhihu-cli via
// ~/workspace/custom-connectors/custom.zhihu/bin/zhihu.py,
// which injects a fresh authd surrogate per run.
import http from "node:http";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PORT = 8787;
const HELPER = "/home/hatch/workspace/custom-connectors/custom.zhihu/bin/zhihu.py";
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const CACHE = new Map(); // key -> { at, json }
const TTL = 30 * 60 * 1000;
const BOARD_TTL = 6 * 60 * 60 * 1000;

function run(args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile("python3", [HELPER, ...args], {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        http_proxy: "http://127.0.0.1:18082",
        https_proxy: "http://127.0.0.1:18082",
      },
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      try { resolve(JSON.parse(stdout)); }
      catch (e) { reject(new Error("bad JSON from helper: " + stdout.slice(0, 200))); }
    });
  });
}

function cached(key, fn, ttl = TTL, isValid = () => true) {
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.json);
  return fn().then((json) => {
    // Only cache complete results: a transient failure (zhida error or a
    // missing spectrum) must not be frozen for the whole TTL.
    if (isValid(json)) CACHE.set(key, { at: Date.now(), json });
    else console.error("not caching incomplete result for", key);
    return json;
  });
}

function snippet(item, i) {
  const text = (item.ContentText || item.Summary || "").replace(/\s+/g, " ").slice(0, 200);
  return `【回答${i + 1}｜${item.Title || "无标题"}｜作者 ${item.AuthorName || "?"}｜赞 ${item.VoteUpCount ?? 0}】${text}`;
}

function answerTextRaw(a) {
  if (!a) return "";
  if (typeof a === "string") return a;
  if (a.choices && a.choices[0]) {
    const m = a.choices[0].message || a.choices[0];
    return m.content || m.reasoning_content || "";
  }
  if (a.Data && typeof a.Data === "string") return a.Data;
  if (a.Data && a.Data.choices) return answerTextRaw(a.Data);
  return "";
}

function parseJsonLoose(text) {
  if (!text) return null;
  const clean = String(text).replace(/```json|```/g, "");
  const m = clean.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

// 立场分类：一次 fast 直答，给每条回答定 支持/反对/中立，并算争议指数。
// score = 两派越均衡越高：100 * 2*min(p,c)/(p+c)，一面倒或全中立则低。
async function classifyTopic(q, items) {
  const digest = items.slice(0, 10).map(snippet).join("\n");
  const prompt = `命题 P 是「${q}」。下面是 10 条知乎回答摘要：\n${digest}\n\n请判断每条回答对命题 P 的立场，只用 支持 / 反对 / 中立 三个词，每条给一句话理由。`
    + `再给整个话题一个争议指数 score（0-100 的整数：两派人数越接近、论据越针锋相对越高；一面倒或基本无争议则低），并用一句话写出核心分歧 crux。`
    + `只输出 JSON，不要任何解释：{"items":[{"n":1,"stance":"支持","reason":"…"}], "score": 78, "crux":"…"}`;
  let parsed = null;
  for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
    const out = await run(["answer", prompt, "--model", "zhida-fast-1p5"]);
    if (out && typeof out.Code === "number" && out.Code !== 0) {
      throw new Error("zhida code " + out.Code + ": " + (out.Message || ""));
    }
    parsed = parseJsonLoose(answerTextRaw(out));
  }
  if (!parsed || !Array.isArray(parsed.items)) return null;
  const counts = { 支持: 0, 反对: 0, 中立: 0 };
  for (const it of parsed.items) {
    if (counts[it.stance] !== undefined) counts[it.stance]++;
  }
  const p = counts["支持"], c = counts["反对"];
  const balance = (p + c) > 0 ? Math.round(100 * 2 * Math.min(p, c) / (p + c)) : 0;
  return {
    items: parsed.items,
    counts,
    score: typeof parsed.score === "number" ? parsed.score : balance,
    balance,
    crux: parsed.crux || "",
  };
}

async function buildTopic(q) {
  const [zh, gl] = await Promise.all([
    run(["search", q, "--count", "10"]),
    run(["search", q, "--count", "5", "--global"]).catch(() => null),
  ]);
  const items = [...(zh?.Data?.Items || [])];
  const globalItems = [];
  if (gl?.Data?.Items) globalItems.push(...gl.Data.Items);
  const digest = items.slice(0, 10).map(snippet).join("\n");
  const proQ = `命题 P 是「${q}」。下面是 10 条知乎回答摘要：\n${digest}\n\n请只总结支持命题 P 的论点，3-5 条，每条一句话并注明出自回答几。不要总结反对 P 的论点。如果材料中没有支持 P 的明确论据，如实写“材料中未找到支持方明确论据”，不要用反方论点凑数。最后用一句话指出正反双方最大的分歧点。`;
  const conQ = `命题 P 是「${q}」。下面是 10 条知乎回答摘要：\n${digest}\n\n请只总结反对命题 P 的论点，3-5 条，每条一句话并注明出自回答几。不要总结支持 P 的论点。如果材料中没有反对 P 的明确论据，如实写“材料中未找到反对方明确论据”，不要用正方论点凑数。最后用一句话指出正反双方最大的分歧点。`;
  const [pro, con, spectrum] = await Promise.all([
    run(["answer", proQ, "--model", "zhida-thinking-1p5"]).catch((e) => ({ error: e.message })),
    run(["answer", conQ, "--model", "zhida-thinking-1p5"]).catch((e) => ({ error: e.message })),
    classifyTopic(q, items).catch(() => null),
  ]);
  return { q, items, globalItems, pro, con, spectrum };
}

async function buildBoard() {
  const hot = await run(["hot"]);
  const titles = (hot?.Data?.Items || []).slice(0, 8).map((it) => it.Title);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rows = [];
  for (const title of titles) {
    try {
      const zh = await run(["search", title, "--count", "10"]);
      const items = zh?.Data?.Items || [];
      let spec = null;
      try {
        spec = await classifyTopic(title, items);
      } catch (e) {
        // 可能是并行限流，退避 5 秒重试一次
        await sleep(5000);
        spec = await classifyTopic(title, items).catch(() => null);
      }
      if (spec) {
        rows.push({
          title,
          score: spec.score,
          balance: spec.balance,
          counts: spec.counts,
          crux: spec.crux,
          answers: items.length,
        });
      } else {
        console.error("board topic no spectrum:", title);
      }
    } catch (e) {
      console.error("board topic failed:", title, "-", e.message);
    }
    await sleep(2000);
    if (rows.length >= 6) break;
  }
  rows.sort((a, b) => b.score - a.score);
  return { at: new Date().toISOString(), rows };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    if (url.pathname === "/api/hot") {
      const data = await cached("hot", () => run(["hot"]));
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify(data));
    }
    if (url.pathname === "/api/board") {
      const data = await cached("board", buildBoard, BOARD_TTL, (d) => (d.rows || []).length > 0);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify(data));
    }
    if (url.pathname === "/api/topic") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) { res.statusCode = 400; return res.end(JSON.stringify({ error: "missing q" })); }
      const data = await cached("topic:" + q, () => buildTopic(q), TTL, (d) => !(d.pro && d.pro.error) && !(d.con && d.con.error) && !!d.spectrum);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify(data));
    }
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const body = await readFile(path.join(PUBLIC, file));
    res.setHeader("Content-Type", file.endsWith(".html") ? "text/html; charset=utf-8" : "text/plain");
    return res.end(body);
  } catch (e) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ error: String(e.message || e).slice(0, 300) }));
  }
});

server.listen(PORT, () => console.log(`guanlan on http://127.0.0.1:${PORT}`));
