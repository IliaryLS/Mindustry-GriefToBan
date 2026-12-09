#!/usr/bin/env node
"use strict";

// GriefToBan . main.js 源码级红线（0.1.3 性能回归）
//
// 背景（用户 2026-11-12 报「启用 Grief to Ban 后进地图编辑器加载很久、长时间未响应」）：
//   1) seqGet() 老写法先试 seq.get(i)，但 v160 的 mindustry.entities.EntityGroup 没有 get(int)
//      （EntityGroup.java:231/235 只有 index(int)/size()）⇒ 每个方块抛一次 TypeError 再被 catch，
//      大图 8311 方块 × 每秒 3 遍扫描 ≈ 每秒 2.5 万次异常。
//   2) scanReactors / scanGenerators / scanVirusQuick 三遍全图扫描，合并成一遍 scanWorld。
//   3) 地图编辑器（Rules.editor）里整套逻辑不该跑。
//   4) 名单每次变更就 autosave settings.bin ⇒ 主线程磁盘 I/O；改成脏标记 + tick 里节流落盘。
//   5) 一轮最多处置 GTB_PUNISH.max 个建造者，防一次性几十次 autosave/广播。
//   6) dbg() 每行一次 open/append/close ⇒ 改成内存缓冲 + dbgFlush() 批量落盘。
//   7) v0.1.5 新功能「进服后第一个动作就是拆建筑 ⇒ 拉黑 + 通告 + 把建筑按原样放回」：
//      firstMark 只在 onJoin 末尾对 target 标记；onBuildEnd 的 breaking 分支必须解析在 var p = null 之前
//      （拆除事件在 tile.remove() 之前触发，先判 firstBreak 再走建造登记）；restoreTile 只在原位是
//      Blocks.air 时才放回，避免盖掉别人刚铺的方块。lib 的 BH_KEYS / DEFAULTS / REASON 与 ui 的
//      behaviorRow("firstBreak") 也在这里一起守（跨文件契约，改一处漏一处会错位）。
//
// 这里只读源码文本做断言（不执行 main.js，它依赖 Java/Rhino 运行时），所以能在纯 Node 里跑。
// 零依赖；不改 GriefToBan/ 下任何文件。
// 运行：node tests/grief-to-ban/run_perf_static_tests.js
// 全绿：打印 "GTB perf static: N passed" 并 exit 0；失败：打印期望/实际（含行号）+ exit 1。

var path = require("path");
var fs = require("fs");

var ROOT = path.resolve(__dirname, "..", "..");
// 默认只查仓库里的 main.js；GTB_MAIN_JS 只给测试自己用（拿临时副本验证红线真的会红）。
var MAIN_FILE = process.env.GTB_MAIN_JS
  ? path.resolve(process.env.GTB_MAIN_JS)
  : path.join(ROOT, "GriefToBan", "scripts", "main.js");
var MAIN_REL = process.env.GTB_MAIN_JS
  ? String(process.env.GTB_MAIN_JS)
  : "GriefToBan/scripts/main.js";

var passed = 0;
var failures = [];
var stats = Object.create(null);
var notes = [];
var sectionName = "(root)";

function section(name) {
  sectionName = name;
  if (!stats[name]) stats[name] = { passed: 0, failed: 0 };
}

function ok(name, cond, expected, actual) {
  if (!stats[sectionName]) stats[sectionName] = { passed: 0, failed: 0 };
  if (cond) {
    stats[sectionName].passed++;
    passed++;
    return true;
  }
  stats[sectionName].failed++;
  failures.push({
    section: sectionName,
    name: name,
    expected: expected,
    actual: actual,
  });
  return false;
}

function lineAt(text, index) {
  if (index < 0) return -1;
  var n = 0;
  for (var i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) n++;
  }
  return n + 1;
}

function where(text, index) {
  return index < 0 ? "未出现" : MAIN_REL + ":" + lineAt(text, index);
}

// 把 // 与 /* */ 注释替换成等长空格（保留换行），这样：
//   - 索引/行号不变，仍可直接报 main.js:<行号>；
//   - 注释里提到的名字（例如「原来先试 seq.get(i)」的说明）不会误伤计数断言。
// 字符串字面量原样保留（扫描时按引号跳过，注释符出现在字符串里不算注释）。
function stripComments(src) {
  var out = [];
  var i = 0;
  var n = src.length;
  var mode = 0; // 0=code 1=line 2=block 3='...' 4="..."
  while (i < n) {
    var c = src.charAt(i);
    var c2 = src.substr(i, 2);
    if (mode === 0) {
      if (c2 === "//") { mode = 1; out.push("  "); i += 2; continue; }
      if (c2 === "/*") { mode = 2; out.push("  "); i += 2; continue; }
      if (c === '"') { mode = 4; out.push(c); i++; continue; }
      if (c === "'") { mode = 3; out.push(c); i++; continue; }
      out.push(c); i++; continue;
    }
    if (mode === 1) {
      if (c === "\n") { mode = 0; out.push("\n"); } else out.push(" ");
      i++; continue;
    }
    if (mode === 2) {
      if (c2 === "*/") { mode = 0; out.push("  "); i += 2; continue; }
      out.push(c === "\n" ? "\n" : " ");
      i++; continue;
    }
    // 字符串里
    if (c === "\\") { out.push(c); out.push(src.charAt(i + 1) || ""); i += 2; continue; }
    if ((mode === 4 && c === '"') || (mode === 3 && c === "'")) { mode = 0; out.push(c); i++; continue; }
    out.push(c); i++;
  }
  return out.join("");
}

// 找到 "function name(" 的函数体（含首尾花括号），返回 {body, startLine, endLine}。
// 花括号配对时跳过字符串，避免字符串里的 { } 干扰。
function findFunction(text, name) {
  var re = new RegExp("function\\s+" + name + "\\s*\\(");
  var m = re.exec(text);
  if (!m) return null;
  var braceStart = text.indexOf("{", m.index + m[0].length);
  if (braceStart < 0) return null;
  var depth = 0;
  var quote = "";
  for (var i = braceStart; i < text.length; i++) {
    var c = text.charAt(i);
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        return {
          body: text.slice(braceStart, i + 1),
          startLine: lineAt(text, m.index),
          endLine: lineAt(text, i),
        };
      }
    }
  }
  return null;
}

function occurrences(text, needle) {
  var out = [];
  var at = text.indexOf(needle);
  while (at >= 0) {
    out.push(at);
    at = text.indexOf(needle, at + needle.length);
  }
  return out;
}

function inBody(fn, needle) {
  return fn != null && fn.body.indexOf(needle) >= 0;
}

function bodyPos(fn, needle) {
  return fn == null ? -1 : fn.body.indexOf(needle);
}

function fnLabel(fn) {
  return fn == null ? "(函数不存在)" : MAIN_REL + ":" + fn.startLine + "-" + fn.endLine;
}

// 找到从某位置起紧随其后的第一个 { ... } 块（用于 ET.WorldLoadEvent 的回调体等）。
function blockAt(text, fromIndex) {
  var braceStart = text.indexOf("{", fromIndex);
  if (braceStart < 0) return null;
  var depth = 0;
  var quote = "";
  for (var i = braceStart; i < text.length; i++) {
    var c = text.charAt(i);
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        return {
          body: text.slice(braceStart, i + 1),
          startLine: lineAt(text, braceStart),
          endLine: lineAt(text, i),
        };
      }
    }
  }
  return null;
}

// 找 "var name =" 的声明位置
function declaration(text, name) {
  var re = new RegExp("\\bvar\\s+" + name + "\\s*=");
  var m = re.exec(text);
  return m ? { index: m.index, line: lineAt(text, m.index) } : null;
}

function bodyWhere(fn, offset) {
  if (fn == null || offset < 0) return fnLabel(fn);
  return MAIN_REL + ":" + (fn.startLine + lineAt(fn.body, offset) - 1);
}

var src = "";
try {
  src = fs.readFileSync(MAIN_FILE, "utf8");
} catch (err) {
  console.log("GTB perf static: FAILED to read " + MAIN_REL);
  console.log("  " + String(err && err.message ? err.message : err));
  process.exit(1);
}

var clean = stripComments(src);

// v0.1.5 起还守两处跨文件契约：gtb-lib.js 的开关表 / gtb-ui.js 的设置行。
// GTB_LIB_JS / GTB_UI_JS 只给测试自己用（拿临时副本验证断言真的会红）。
var LIB_REL = process.env.GTB_LIB_JS ? String(process.env.GTB_LIB_JS) : "GriefToBan/scripts/gtb-lib.js";
var UI_REL = process.env.GTB_UI_JS ? String(process.env.GTB_UI_JS) : "GriefToBan/scripts/gtb-ui.js";
function readClean(rel) {
  var file = path.resolve(ROOT, rel);
  try {
    return { text: stripComments(fs.readFileSync(file, "utf8")), rel: rel, ok: true, err: "" };
  } catch (err) {
    return { text: "", rel: rel, ok: false, err: String(err && err.message ? err.message : err) };
  }
}
function whereIn(src, needle) {
  var at = src.text.indexOf(needle);
  return at < 0 ? "未出现（" + src.rel + "）" : src.rel + ":" + lineAt(src.text, at);
}
var LIB_SRC = readClean(LIB_REL);
var UI_SRC = readClean(UI_REL);

var F = {};
var FN_NAMES = [
  "seqGet", "seqIter", "seqEach",
  "watchKind", "watchAdd", "watchDrop", "watchCount", "watchLive",
  "seedWatch", "sweepWorld", "watchStep",
  "tick", "onBuildEnd", "onConfig", "onBuildDestroy", "bindEvents", "stepLogic",
  "inEditor", "dbg", "dbgFlush", "dbgClear", "flushSettings", "swrite", "selfTestWrite",
  "firstMark", "firstClear", "firstPending", "firstRecent", "tileSnapshot", "restoreTile",
  "firstBreakCheck", "itemSnapshot", "liquidSnapshot", "restoreInventory",
  "onBuildBegin", "firstBreakBegin", "breakSnapshot", "isConstructBlock", "placeBlock",
  "onJoin", "onLeave", "noteInteract", "punish",
  "eachPlayer", "isHost", "isTrusted", "isTrustedOwner", "isHumanTeam", "refreshHumanTeams",
  "checkVirus", "checkReactorNear", "stepReactor", "stepGen", "handleBlastGen", "stepLogic", "registerTabMenu", "registerSettings", "openGtbDialog", "openBlacklistDialog",
  "buildCategory", "buildSettingsTable", "isClientGuard", "clientTrigger", "drainChatQueue", "formatIcons",
  "isLocalClientAdmin", "canSwitchTeam", "switchPlayerTeam", "openTeamPickerDialog", "hostLocale", "notifyHost", "checkHostLocaleMismatch", "isVirusCode", "playerByUuid",
  "targetOf", "playerByLastAccessed", "isLiquidTankName", "findSlagFeederForOilTank", "handleSlagOil", "stepOilTank",
  "onPeerChat", "scanVoteChat", "tryQueueAutoVoteYes", "broadcastThrottled",
  "reportFirstAction", "queueClientTeleportBreak", "stepClientTeleportBreak",
];
for (var fi = 0; fi < FN_NAMES.length; fi++) {
  F[FN_NAMES[fi]] = findFunction(clean, FN_NAMES[fi]);
}

// ================================================================ 1. seqGet 热路径
section("seqGet 热路径");
ok(
  "seqGet 存在",
  F.seqGet != null,
  "main.js 里应有 function seqGet(seq, i)",
  F.seqGet == null ? "没找到 function seqGet(" : fnLabel(F.seqGet)
);
ok(
  "seqGet 里调用 seq.index(i)",
  inBody(F.seqGet, "seq.index("),
  "seqGet 首选 EntityGroup.index(int)（v160 里唯一存在的按下标取值）",
  "seqGet 函数体里找不到 seq.index(（" + fnLabel(F.seqGet) + "）"
);
(function () {
  var idxPos = bodyPos(F.seqGet, "seq.index(");
  var getPos = bodyPos(F.seqGet, "seq.get(");
  ok(
    "seqGet 里 seq.index( 在 seq.get( 之前",
    idxPos >= 0 && (getPos < 0 || idxPos < getPos),
    "Hot path 必须先 index(i)；seq.get(i) 只能作为兜底、且排在其后",
    "index 位置=" + idxPos + "，seq.get( 位置=" + getPos + "（" + fnLabel(F.seqGet) + "）"
  );
})();
ok(
  "seqIter 存在且只用 seq.index(",
  F.seqIter != null && inBody(F.seqIter, "seq.index(") && !inBody(F.seqIter, "seq.get("),
  "热路径遍历函数 seqIter：size 只算一次、循环里只调 index(i)，不碰 get(i)",
  F.seqIter == null ? "没找到 function seqIter(" : "seqIter 体：" + F.seqIter.body.replace(/\s+/g, " ").slice(0, 160)
);

// ================================================================ 2. 事件驱动观察表（0.1.4）
section("事件驱动观察表");
ok(
  "GTB_WATCH 表存在",
  /var\s+GTB_WATCH\s*=\s*\{\s*react:\s*\{\},\s*gen:\s*\{\},\s*logic:\s*\{\}\s*\}/.test(clean),
  "var GTB_WATCH = { react: {}, gen: {}, logic: {} }",
  "没找到 GTB_WATCH 三表声明"
);
var LEGACY = ["scanWorld", "scanReactors", "scanGenerators", "scanVirusQuick"];
var legacyHits = [];
for (var li = 0; li < LEGACY.length; li++) {
  var ln = LEGACY[li];
  var occ = occurrences(clean, ln);
  if (occ.length) legacyHits.push(ln + "(" + occ.length + " 处，首个 " + where(clean, occ[0]) + ")");
}
ok(
  "旧的全图扫描函数已不存在",
  legacyHits.length === 0,
  "scanWorld / scanReactors / scanGenerators / scanVirusQuick 全部删除，由 watchStep 走三张观察表",
  legacyHits.length === 0 ? "已全部消失" : "仍存在：" + legacyHits.join("；")
);
var WATCH_FNS = ["watchKind", "watchAdd", "watchDrop", "watchCount", "watchLive", "seedWatch", "sweepWorld", "watchStep"];
var missingWatch = [];
for (var wi = 0; wi < WATCH_FNS.length; wi++) {
  if (F[WATCH_FNS[wi]] == null) missingWatch.push(WATCH_FNS[wi]);
}
ok(
  "观察表整套函数都在",
  missingWatch.length === 0,
  WATCH_FNS.join(" / "),
  missingWatch.length === 0 ? "齐备" : "缺少：" + missingWatch.join(", ")
);
ok(
  "watchStep 不直接走 Groups.build",
  F.watchStep != null && !inBody(F.watchStep, "Groups.build"),
  "watchStep 每秒只遍历 GTB_WATCH.react / .gen / .logic，绝不再扫全图",
  F.watchStep == null ? "没找到 function watchStep(" : "watchStep 里出现了 Groups.build（" + fnLabel(F.watchStep) + "）"
);
var DISPATCH = [
  ["stepReactor(", "钍堆"],
  ["stepGen(", "爆混发电机"],
  ["stepLogic(", "自复制逻辑"],
];
for (var di = 0; di < DISPATCH.length; di++) {
  var dname = DISPATCH[di][0];
  ok(
    "watchStep 分派到 " + dname,
    inBody(F.watchStep, dname),
    "watchStep 遍历观察表分派到 " + dname + "（" + DISPATCH[di][1] + "）",
    "watchStep 函数体里找不到 " + dname + "（" + fnLabel(F.watchStep) + "）"
  );
}
ok(
  "watchLive 用 isValid() 清理失效条目",
  inBody(F.watchLive, "isValid") && inBody(F.watchStep, "watchLive(") && inBody(F.watchStep, "watchDrop("),
  "watchStep 里用 watchLive(b) 验活，失效的调 watchDrop(k)",
  "watchLive/watchDrop 调用缺失（" + fnLabel(F.watchStep) + "）"
);
ok(
  "建造 / 配置 / 拆除事件都维护观察表",
  inBody(F.onBuildEnd, "watchAdd(") && inBody(F.onConfig, "watchAdd(") && inBody(F.onBuildDestroy, "watchDrop("),
  "onBuildEnd / onConfig 调 watchAdd；onBuildDestroy 调 watchDrop",
  "onBuildEnd=" + inBody(F.onBuildEnd, "watchAdd(") + " onConfig=" + inBody(F.onConfig, "watchAdd(") + " onBuildDestroy=" + inBody(F.onBuildDestroy, "watchDrop(")
);
ok(
  "bindEvents 订阅了 BlockDestroyEvent 与 WorldLoadEvent",
  inBody(F.bindEvents, "ET.BlockDestroyEvent") && inBody(F.bindEvents, "onBuildDestroy(") && inBody(F.bindEvents, "seedWatch("),
  "Events.on(ET.BlockDestroyEvent, ...) + WorldLoadEvent 里 seedWatch()",
  "bindEvents 缺 BlockDestroyEvent 或 seedWatch（" + fnLabel(F.bindEvents) + "）"
);
ok(
  "sweepWorld 有小预算（<=128/tick）且不调处置函数",
  F.sweepWorld != null &&
    /budget:\s*(\d+)/.test(clean) &&
    Number(/budget:\s*(\d+)/.exec(clean)[1]) <= 128 &&
    !inBody(F.sweepWorld, "stepReactor(") &&
    !inBody(F.sweepWorld, "stepGen(") &&
    !inBody(F.sweepWorld, "stepLogic("),
  "GTB_SWEEP.budget <= 128（每 tick 最多登记这么多），sweepWorld 只 watchAdd 不处置",
  F.sweepWorld == null ? "没找到 function sweepWorld(" : "sweepWorld 预算或调用越界（" + fnLabel(F.sweepWorld) + "）"
);
ok(
  "tick 每 250ms 走一次 sweepWorld，每秒走一次 watchStep",
  inBody(F.tick, "sweepWorld()") && inBody(F.tick, "watchStep(") && inBody(F.tick, "now - GTB.lastScan >= 1000"),
  "tick 里 sweepWorld() + 每 1000ms 调 watchStep(now)",
  "tick 缺少 sweepWorld / watchStep / 1000ms 节奏（" + fnLabel(F.tick) + "）"
);
ok(
  "GTB_PERF 记录 scan/worst",
  /var\s+GTB_PERF\s*=\s*\{\s*scan:\s*0,\s*worst:\s*0,\s*builds:\s*0\s*\}/.test(clean),
  "var GTB_PERF = { scan: 0, worst: 0, builds: 0 }",
  "没找到 GTB_PERF 的三个字段定义"
);
ok(
  "watchStep 计算耗时",
  inBody(F.watchStep, "GTB_PERF.scan") && inBody(F.watchStep, "GTB_PERF.worst") && inBody(F.watchStep, "nowNanos()"),
  "watchStep 用 nowNanos() 记 GTB_PERF.scan / worst（心跳里才看得到真实开销）",
  "nowNanos=" + inBody(F.watchStep, "nowNanos()") + "，GTB_PERF.scan=" + inBody(F.watchStep, "GTB_PERF.scan") + "，worst=" + inBody(F.watchStep, "GTB_PERF.worst")
);
ok(
  "心跳行带 watch= 与 sweep= 与 scan=NNms",
  inBody(F.tick, '" watch="') && inBody(F.tick, '" sweep="') && inBody(F.tick, '" scan=" + Math.round(GTB_PERF.scan) + "ms worst="'),
  "dbg 心跳行含 watch= / sweep= / scan=NNms worst=NNms（真机排查靠这一行）",
  "心跳行里缺少 watch=/sweep=/scan= 片段（" + fnLabel(F.tick) + "）"
);
ok(
  "GTB_PUNISH.max === 6",
  /GTB_PUNISH\s*=\s*\{\s*n:\s*0,\s*max:\s*6\s*\}/.test(clean),
  "var GTB_PUNISH = { n: 0, max: 6 }（一轮最多处置 6 个，其余下一秒再拉黑）",
  "没找到 GTB_PUNISH = { n: 0, max: 6 }"
);

// ================================================================ 3. 编辑器早退
section("编辑器早退");
var guarded = [
  ["tick", F.tick],
  ["onBuildEnd", F.onBuildEnd],
  ["onConfig", F.onConfig],
  ["onBuildDestroy", F.onBuildDestroy],
];
for (var gi = 0; gi < guarded.length; gi++) {
  var gname = guarded[gi][0];
  var gfn = guarded[gi][1];
  ok(
    gname + " 里有 if (inEditor()) return;",
    inBody(gfn, "if (inEditor()) return;"),
    "function " + gname + " 开头（动了世界之前）必须有 if (inEditor()) return;",
    "没找到（" + fnLabel(gfn) + "）"
  );
}
(function () {
  var a = bodyPos(F.tick, "if (inEditor()) return;");
  var b = bodyPos(F.tick, "watchStep(");
  var c = bodyPos(F.tick, "sweepWorld()");
  ok(
    "tick 的编辑器早退在 sweepWorld / watchStep 之前",
    a >= 0 && b >= 0 && c >= 0 && a < c && a < b,
    "先 inEditor() 早退，再谈扫表（否则编辑器里照样扫）",
    "inEditor=" + a + "，sweepWorld=" + c + "，watchStep=" + b
  );
})();
(function () {
  var a = bodyPos(F.tick, "flushSettings(");
  var b = bodyPos(F.tick, "if (inEditor()) return;");
  ok(
    "tick 里落盘在编辑器早退之前",
    a >= 0 && b >= 0 && a < b,
    "编辑器里改设置也得存得住：dbgFlush/flushSettings 放在 inEditor 早退之前，只是不扫世界",
    "flushSettings 位置=" + a + "，inEditor 早退位置=" + b
  );
})();
(function () {
  var a = bodyPos(F.onBuildEnd, "if (inEditor()) return;");
  var b = bodyPos(F.onBuildEnd, "checkVirus(");
  ok(
    "onBuildEnd 早退在 checkVirus 之前",
    a >= 0 && b >= 0 && a < b,
    "编辑器里不改 enabled、不记建造者：早退必须早于 checkVirus/checkReactorNear 等世界操作",
    "inEditor 位置=" + a + "，checkVirus 位置=" + b
  );
})();
(function () {
  var a = bodyPos(F.onConfig, "if (inEditor()) return;");
  var b = bodyPos(F.onConfig, "noteInteract(");
  ok(
    "onConfig 早退在 noteInteract 之前",
    a >= 0 && b >= 0 && a < b,
    "编辑器里的方块配置不算玩家交互：早退必须早于 noteInteract",
    "inEditor 位置=" + a + "，noteInteract 位置=" + b
  );
})();
ok(
  "心跳/WorldLoad 日志带 editor=1",
  clean.indexOf('(inEditor() ? 1 : 0)') >= 0 && /dbg\("world loaded "/.test(clean),
  "心跳行 \" editor=\" + (inEditor() ? 1 : 0) 与 WorldLoad 的 editor=1 提示（排查用）",
  "没找到 editor=1 的诊断输出"
);

// ================================================================ 4. autosave 单点
section("autosave 单点");
var AUTO = "Core.settings.autosave()";
var autoPositions = occurrences(clean, AUTO);
ok(
  "flushSettings 里有且只有一次 autosave",
  occurrences(F.flushSettings ? F.flushSettings.body : "", AUTO).length === 1,
  "设置落盘唯一入口：flushSettings(now) 里 Core.settings.autosave()",
  "flushSettings 里出现 " + occurrences(F.flushSettings ? F.flushSettings.body : "", AUTO).length + " 次（" + fnLabel(F.flushSettings) + "）"
);
ok(
  "flushSettings 有 1500ms 节流与脏标记",
  inBody(F.flushSettings, "if (!GTB_DIRTY.on) return;") && inBody(F.flushSettings, "now - GTB_DIRTY.at < 1500"),
  "if (!GTB_DIRTY.on) return; + if (now - GTB_DIRTY.at < 1500) return;（tick 每 1.5s 最多落一次盘）",
  "flushSettings 里缺脏标记门或 1500ms 节流（" + fnLabel(F.flushSettings) + "）"
);
var hotFns = ["tick", "watchStep", "sweepWorld", "swrite", "dbg", "dbgFlush"];
var hotOffenders = [];
for (var hi = 0; hi < hotFns.length; hi++) {
  if (inBody(F[hotFns[hi]], AUTO)) hotOffenders.push(hotFns[hi]);
}
ok(
  "热路径函数里没有 autosave",
  hotOffenders.length === 0,
  "tick / watchStep / sweepWorld / swrite / dbg / dbgFlush 里一次都不能出现 Core.settings.autosave()",
  hotOffenders.length === 0 ? "干净" : "出现在：" + hotOffenders.join(", ") + "（" + fnLabel(F[hotOffenders[0]]) + "）"
);
(function () {
  var allowed = [];
  var outside = [];
  for (var i = 0; i < autoPositions.length; i++) {
    var p = autoPositions[i];
    var inFlush = F.flushSettings != null &&
      p >= clean.indexOf(F.flushSettings.body) &&
      p < clean.indexOf(F.flushSettings.body) + F.flushSettings.body.length;
    var inSelfTest = F.selfTestWrite != null &&
      p >= clean.indexOf(F.selfTestWrite.body) &&
      p < clean.indexOf(F.selfTestWrite.body) + F.selfTestWrite.body.length;
    if (inFlush) allowed.push("flushSettings(" + where(clean, p) + ")");
    else if (inSelfTest) {
      allowed.push("selfTestWrite(" + where(clean, p) + ")");
      notes.push(
        "Core.settings.autosave() 在 " + where(clean, p) + " 还有 1 处，位于 selfTestWrite（界面「写入自检」按钮，"
        + "用户点一次才跑一次、不是热路径）。若要让「全文件只此一处」绝对成立，删掉那一行即可，本测试会随之收紧。"
      );
    } else outside.push(where(clean, p));
  }
  ok(
    "autosave 只落在 flushSettings / selfTestWrite",
    outside.length === 0 && autoPositions.length >= 1 && autoPositions.length <= 2,
    "非注释代码里 autosave 出现 1~2 次：flushSettings 唯一热路径入口 + selfTestWrite（手动按钮）；"
    + "其它任何位置出现都算回归（每次名单变动写 287KB settings.bin）",
    "出现 " + autoPositions.length + " 次：" + allowed.concat(outside).join(", ")
  );
})();
ok(
  "swrite 同值不重复写",
  inBody(F.swrite, "if (String(sread(key)) === s) return;") && inBody(F.swrite, "GTB_DIRTY.on = true;"),
  "swrite 内容没变就直接 return，只在真写成功时置 GTB_DIRTY.on = true",
  "swrite 里缺「同值不写」或脏标记（" + fnLabel(F.swrite) + "）"
);

// ================================================================ 5. inEditor 判定
section("inEditor 判定");
ok(
  "inEditor 用 r.editor === true 判定",
  inBody(F.inEditor, "r.editor === true"),
  "function inEditor() 里 if (r != null && r.editor === true)（Rules.editor，Rules.java:51）",
  "没找到 r.editor === true（" + fnLabel(F.inEditor) + "）"
);
ok(
  "inEditor 对空 state 返回 false",
  inBody(F.inEditor, "if (st == null) return false;") && inBody(F.inEditor, "Vars.state"),
  "无头/未进入世界时 Vars.state == null ⇒ 返回 false，不抛",
  "缺 Vars.state/null 保护（" + fnLabel(F.inEditor) + "）"
);

// ================================================================ 6. dbg 缓冲
section("dbg 缓冲");
ok(
  "dbg 不再直接 writeString",
  F.dbg != null && !inBody(F.dbg, "writeString"),
  "dbg(msg) 只把行推进 GTB_DBG_BUF.lines（攒满 40 行才 dbgFlush），不做文件 I/O",
  F.dbg == null ? "没找到 function dbg(" : "dbg 里仍有 writeString（" + fnLabel(F.dbg) + "）"
);
ok(
  "dbgFlush 才是写盘点",
  inBody(F.dbgFlush, "writeString") && inBody(F.dbgFlush, "f.writeString(s, true)"),
  "dbgFlush() 里 f.writeString(s, true) 一次批量追加",
  "dbgFlush 里找不到 f.writeString(s, true)（" + fnLabel(F.dbgFlush) + "）"
);
(function () {
  var wsPos = occurrences(clean, "writeString");
  var bad = [];
  for (var i = 0; i < wsPos.length; i++) {
    var p = wsPos[i];
    var inFlush = F.dbgFlush != null &&
      p >= clean.indexOf(F.dbgFlush.body) &&
      p < clean.indexOf(F.dbgFlush.body) + F.dbgFlush.body.length;
    var inClear = F.dbgClear != null &&
      p >= clean.indexOf(F.dbgClear.body) &&
      p < clean.indexOf(F.dbgClear.body) + F.dbgClear.body.length;
    if (!inFlush && !inClear) bad.push(where(clean, p));
  }
  ok(
    "writeString 只出现在 dbgFlush / dbgClear",
    bad.length === 0 && wsPos.length > 0,
    "文件写入只允许 dbgFlush（批量追加）与 dbgClear（清空重写），别处出现 writeString 就是逐行 I/O 回归",
    bad.length === 0 ? wsPos.length + " 处，均在白名单内" : "越界：" + bad.join(", ")
  );
})();
ok(
  "dbg 攒满 40 行触发 dbgFlush",
  inBody(F.dbg, "dbgFlush()") && inBody(F.dbg, ">= 40"),
  "dbg 里 if (GTB_DBG_BUF.lines.length >= 40) dbgFlush();",
  "dbg 里缺 40 行批量落盘触发（" + fnLabel(F.dbg) + "）"
);
ok(
  "tick 每 500ms 冲一次缓冲",
  inBody(F.tick, "dbgFlush()") && inBody(F.tick, ">= 500"),
  "tick 里 if (GTB_DBG_BUF.lines.length > 0 && now - GTB_DBG_BUF.at >= 500) dbgFlush();",
  "tick 里缺 500ms dbgFlush（" + fnLabel(F.tick) + "）"
);
ok(
  "日志行数上限 3000",
  inBody(F.dbg, ">= 3000"),
  "dbg 里 if (GTB_DBG.lines >= 3000) return;（日志不无限长）",
  "dbg 里缺 3000 行上限（" + fnLabel(F.dbg) + "）"
);

// ================================================================ 7. 进服第一个动作拆建筑
section("进服第一个动作拆建筑");

(function () {
  var need = ["firstMark", "firstClear", "firstPending", "tileSnapshot", "restoreTile", "firstBreakCheck"];
  var miss = [];
  for (var i = 0; i < need.length; i++) if (F[need[i]] == null) miss.push(need[i]);
  var decl = declaration(clean, "GTB_FIRST");
  ok(
    "GTB_FIRST 表 + 六个 first* 函数都在",
    decl != null && miss.length === 0,
    "var GTB_FIRST = {}; 且 firstMark / firstClear / firstPending / tileSnapshot / restoreTile / firstBreakCheck 六个函数都要在",
    (decl == null ? "缺 var GTB_FIRST = {};" : where(clean, decl.index)) +
      (miss.length ? "；缺函数：" + miss.join(", ") : "")
  );
})();
ok(
  "firstMark 忽略没有 uuid 的玩家",
  inBody(F.firstMark, 'if (uuid === "") return;'),
  "firstMark 里 if (uuid === \"\") return;（没 uuid 跟踪不了，直接不记）",
  "firstMark 里缺空 uuid 守卫（" + fnLabel(F.firstMark) + "）"
);
(function () {
  var needle = 'if (targetOf(p) === "target") firstMark(p);';
  var pos = bodyPos(F.onJoin, needle);
  var tail = F.onJoin == null || pos < 0 ? -1 : F.onJoin.body.length - (pos + needle.length);
  ok(
    "onJoin 末尾按 target 标记 firstMark",
    pos >= 0 && tail >= 0 && tail < 80,
    "onJoin 结尾 if (targetOf(p) === \"target\") firstMark(p);（只跟踪 target：管理员 / 观察模式外人不受影响）",
    pos < 0
      ? "onJoin 里没找到该语句（" + fnLabel(F.onJoin) + "）"
      : "找到了，但后面还有 " + tail + " 个字符，不像是最后一步（" + bodyWhere(F.onJoin, pos) + "）"
  );
})();
ok(
  "onLeave 清掉 GTB_FIRST 记录",
  inBody(F.onLeave, "delete GTB_FIRST[uuid];"),
  "onLeave 里 delete GTB_FIRST[uuid];（离服就忘，重进重新算第一动作）",
  "onLeave 里没有 delete GTB_FIRST[uuid];（" + fnLabel(F.onLeave) + "）"
);
(function () {
  var at = clean.indexOf("ET.WorldLoadEvent");
  var blk = at < 0 ? null : blockAt(clean, at);
  ok(
    "WorldLoadEvent 回调重置 GTB_FIRST",
    inBody(blk, "GTB_FIRST = {};"),
    "换图时 GTB_FIRST = {};（上局的人不能带到新地图）",
    at < 0
      ? "bindEvents 里没找到 ET.WorldLoadEvent"
      : "WorldLoadEvent 回调体里没有 GTB_FIRST = {};（" +
        (blk == null ? "回调体没解析出来" : where(clean, clean.indexOf(blk.body))) + "）"
  );
})();

var brkPos = bodyPos(F.onBuildEnd, "if (e.breaking === true)");
var pVarPos = bodyPos(F.onBuildEnd, "var p = null;");
ok(
  "onBuildEnd 单独处理 breaking 拆除事件",
  brkPos >= 0,
  "if (e.breaking === true) { ... }（ConstructBlock.deconstructFinish 在 tile.remove() 之前带 builder 触发）",
  "onBuildEnd 里没有 if (e.breaking === true)（" + fnLabel(F.onBuildEnd) + "）"
);
ok(
  "breaking 分支在 var p = null 之前",
  brkPos >= 0 && pVarPos > brkPos,
  "先处理拆除（此时 e.unit 是拆除者），再解析建造者 var p；顺序反了就拿不到正确的 p",
  "breaking 位置=" + brkPos + "，var p = null 位置=" + pVarPos + "（" + fnLabel(F.onBuildEnd) + "）"
);
ok(
  "breaking 分支调 firstBreakCheck(e, pb)",
  inBody(F.onBuildEnd, "firstBreakCheck(e, pb)"),
  "breaking 分支里 firstBreakCheck(e, pb)（pb 由 e.unit.getPlayer() 得来）",
  "breaking 分支里没调 firstBreakCheck(e, pb)（" + fnLabel(F.onBuildEnd) + "）"
);
ok(
  "非 breaking 路径 firstClear(p)",
  pVarPos >= 0 && bodyPos(F.onBuildEnd, "firstClear(p);") > pVarPos,
  "建方块也算「做过别的事」：非 breaking 路径在 var p 之后调 firstClear(p)",
  "onBuildEnd 里 firstClear(p); 位置=" + bodyPos(F.onBuildEnd, "firstClear(p);") +
    "，var p = null 位置=" + pVarPos + "（" + fnLabel(F.onBuildEnd) + "）"
);
ok(
  "firstBreakCheck 受 bh.firstBreak 开关控制",
  inBody(F.firstBreakCheck, "!cfg0.bh.firstBreak") && inBody(F.firstBreakCheck, "firstClear(p)"),
  "if (!cfg0.enable || !cfg0.bh.firstBreak) { firstClear(p); return; }",
  "firstBreakCheck 里缺 firstBreak 开关判断（" + fnLabel(F.firstBreakCheck) + "）"
);
ok(
  "firstBreakCheck 只处置 target 且跳过受信任人员",
  inBody(F.firstBreakCheck, 'isTrusted(p) || targetOf(p) !== "target"'),
  "if (isTrusted(p) || targetOf(p) !== \"target\") { firstClear(p); return; }",
  "firstBreakCheck 里缺受信任 / target 判断（" + fnLabel(F.firstBreakCheck) + "）"
);
ok(
  "firstBreakCheck 用 REASON.firstBreak 拉黑",
  inBody(F.firstBreakCheck, "punish(p, LIB.REASON.firstBreak);"),
  "punish(p, LIB.REASON.firstBreak)（reason 文案由 lib 统一维护）",
  "firstBreakCheck 里没调 punish(p, LIB.REASON.firstBreak)（" + fnLabel(F.firstBreakCheck) + "）"
);
ok(
  "拆除后延到下一帧放回建筑",
  inBody(F.firstBreakCheck, "Packages.arc.Core.app.post(") &&
    inBody(F.firstBreakCheck, "restoreTile(t, snap)"),
  "Core.app.post(function () { ... restoreTile(t, snap) ... })：拆除事件后这一帧 tile 才清空，下一帧再放回",
  "firstBreakCheck 里缺 Core.app.post( 或 restoreTile(t, snap)（" + fnLabel(F.firstBreakCheck) + "）"
);
(function () {
  var guard = bodyPos(F.restoreTile, "if (cur !== air");
  var setb = bodyPos(F.restoreTile, "placeBlock(t, snap)");
  ok(
    "restoreTile 只在空位（或允许覆盖的 ConstructBlock）上放回",
    guard >= 0 && setb > guard,
    "先 if (cur !== air && !(allowConstruct === true && isConstructBlock(cur))) return false; 再 placeBlock —— 不许盖掉别人刚铺的方块",
    "guard 位置=" + guard + "，placeBlock 位置=" + setb + "（" + fnLabel(F.restoreTile) + "）"
  );
  ok(
    "restoreTile 还原方块/队伍/朝向/配置",
    setb >= 0 && inBody(F.restoreTile, "nb.configured(null, snap.conf)"),
    "placeBlock(t, snap)（三参 block/team/rot）+ nb.configured(null, snap.conf)（配置方块连 config 一起还原）",
    "restoreTile 里缺 placeBlock(t, snap) 或 configured(null, snap.conf)（" + fnLabel(F.restoreTile) + "）"
  );
})();
(function () {
  var clr = bodyPos(F.onConfig, "firstClear(p);");
  var ni = bodyPos(F.onConfig, "noteInteract(");
  ok(
    "onConfig 里 firstClear 早于 noteInteract",
    clr >= 0 && ni > clr,
    "改配置 = 做过别的事：if (p != null) { firstClear(p); noteInteract(p, \"配置\"); ... }",
    "firstClear 位置=" + clr + "，noteInteract 位置=" + ni + "（" + fnLabel(F.onConfig) + "）"
  );
})();
ok(
  "noteInteract 一进来就 firstClear",
  bodyPos(F.noteInteract, "firstClear(p);") >= 0 &&
    bodyPos(F.noteInteract, "firstClear(p);") < bodyPos(F.noteInteract, "cfg()"),
  "noteInteract 第一句 firstClear(p)（控单位 / 指挥 / 配置都算做过别的事）",
  "noteInteract 里 firstClear(p) 不在开头（" + fnLabel(F.noteInteract) + "）"
);
ok(
  "lib: BH_KEYS / DEFAULTS 都有 firstBreak",
  /var BH_KEYS = \[[^\]]*"firstBreak"\]/.test(LIB_SRC.text) &&
    /bh:\s*\{[^}]*firstBreak:\s*true/.test(LIB_SRC.text),
  "gtb-lib.js: BH_KEYS 末位 \"firstBreak\"、DEFAULTS.bh.firstBreak = true（默认开）",
  LIB_SRC.ok
    ? "BH_KEYS / DEFAULTS 里缺 firstBreak（" + whereIn(LIB_SRC, "BH_KEYS") + "）"
    : "读不到 " + LIB_SRC.rel + "：" + LIB_SRC.err
);
ok(
  "lib: REASON.firstBreak 文案非空",
  /REASON[\s\S]{0,800}?firstBreak:\s*"[^"]+"/.test(LIB_SRC.text),
  "gtb-lib.js: REASON.firstBreak = \"...\"（写进黑名单 reason + 全服通告）",
  LIB_SRC.ok
    ? "REASON 里没有非空的 firstBreak 文案（" + whereIn(LIB_SRC, "var REASON") + "）"
    : "读不到 " + LIB_SRC.rel + "：" + LIB_SRC.err
);
ok(
  "ui: 行为设置里新增 firstBreak 一行（七项）",
  UI_SRC.ok && /behaviorRow\(\s*c\s*,\s*"firstBreak"/.test(UI_SRC.text) &&
    UI_SRC.text.indexOf("七项") >= 0,
  "gtb-ui.js buildBehaviors: behaviorRow(c, \"firstBreak\", ...) 且说明行包含「七项」",
  UI_SRC.ok
    ? "behaviorRow(firstBreak)=" + (/behaviorRow\(\s*c\s*,\s*"firstBreak"/.test(UI_SRC.text) ? "有" : "无") +
      "，七项=" + (UI_SRC.text.indexOf("七项") >= 0 ? "有" : "无") + "（" + whereIn(UI_SRC, "buildBehaviors") + "）"
    : "读不到 " + UI_SRC.rel + "：" + UI_SRC.err
);

// ================================================================ 8. 第一动作的时间窗 + 库存还原（0.1.6）
section("第一动作时间窗与库存还原");

ok(
  "firstRecent 用 nowMs 与登记时间按秒换算",
  F.firstRecent != null &&
    inBody(F.firstRecent, "nowMs()") &&
    inBody(F.firstRecent, "rec.t") &&
    inBody(F.firstRecent, "* 1000"),
  "firstRecent(p, winSec) 里 (nowMs() - rec.t) <= winSec * 1000（时间窗以秒为单位与设置项一致）",
  F.firstRecent == null
    ? "main.js 里没有 function firstRecent("
    : "firstRecent 里缺 nowMs() / rec.t / * 1000（" + fnLabel(F.firstRecent) + "）"
);
ok(
  "firstRecent 先要求还是干净的（done !== true）",
  F.firstRecent != null && inBody(F.firstRecent, "rec.done === true"),
  "rec == null || rec.done === true 就返回 false（已经做过别的事的人不进时间窗判定）",
  "firstRecent 里缺 rec.done === true 的守卫（" + fnLabel(F.firstRecent) + "）"
);
(function () {
  var sw = bodyPos(F.firstBreakCheck, "!cfg0.bh.firstBreak");
  var rc = bodyPos(F.firstBreakCheck, "firstRecent(");
  var rcBeg = bodyPos(F.firstBreakBegin, "firstRecent(");
  ok(
    "反拆家移除时间窗限制：未操控期间持续监控",
    sw >= 0 && rc < 0 && rcBeg < 0,
    "firstBreakBegin 与 firstBreakCheck 都不再受 firstRecent 时间窗限制，只要未操控（firstPending）就持续监控",
    "firstBreakCheck firstRecent=" + rc + "，firstBreakBegin firstRecent=" + rcBeg + "（" + fnLabel(F.firstBreakCheck) + "）"
  );
})();
ok(
  "时间窗没有自己造新设置键",
  LIB_SRC.ok && !/first-window|firstWindow|firstWindowSec/.test(LIB_SRC.text) &&
    /var BH_KEYS = \[[^\]]*"firstBreak"\]/.test(LIB_SRC.text),
  "gtb-lib.js 里没有 first-window / firstWindow 这类新键；BH_KEYS 仍以 firstBreak 收尾（时间窗复用 thInteractWindow）",
  LIB_SRC.ok
    ? "lib 里出现了新的时间窗键（" + whereIn(LIB_SRC, "BH_KEYS") + "）"
    : "读不到 " + LIB_SRC.rel + "：" + LIB_SRC.err
);
(function () {
  var need = ["itemSnapshot", "liquidSnapshot", "restoreInventory"];
  var miss = [];
  for (var i = 0; i < need.length; i++) if (F[need[i]] == null) miss.push(need[i]);
  ok(
    "库存快照 / 还原三个函数都在",
    miss.length === 0,
    "itemSnapshot / liquidSnapshot / restoreInventory 三个函数都要在（拆除瞬间快照，放回时还原）",
    miss.length ? "缺函数：" + miss.join(", ") : ""
  );
})();
ok(
  "itemSnapshot 遍历 content.items()",
  F.itemSnapshot != null && inBody(F.itemSnapshot, "Packages.mindustry.Vars.content.items()"),
  "itemSnapshot 用 Packages.mindustry.Vars.content.items() 的 Seq 逐项 get(item)（不依赖 Java 单方法接口回调）",
  "itemSnapshot 里缺 content.items()（" + fnLabel(F.itemSnapshot) + "）"
);
ok(
  "liquidSnapshot 遍历 content.liquids()",
  F.liquidSnapshot != null && inBody(F.liquidSnapshot, "Packages.mindustry.Vars.content.liquids()"),
  "liquidSnapshot 用 Packages.mindustry.Vars.content.liquids() 的 Seq 逐项 get(liquid)",
  "liquidSnapshot 里缺 content.liquids()（" + fnLabel(F.liquidSnapshot) + "）"
);
ok(
  "tileSnapshot 快照里带 items / liquids 字段",
  inBody(F.tileSnapshot, "items: null") &&
    inBody(F.tileSnapshot, "liquids: null") &&
    inBody(F.tileSnapshot, "itemSnapshot(") &&
    inBody(F.tileSnapshot, "liquidSnapshot("),
  "snap = { ..., items: null, liquids: null } 且 b.items != null 时 itemSnapshot(b.items)、b.liquids != null 时 liquidSnapshot(b.liquids)",
  "tileSnapshot 里缺 items/liquids 初始化或两个快照调用（" + fnLabel(F.tileSnapshot) + "）"
);
(function () {
  var conf = bodyPos(F.restoreTile, "nb.configured(null, snap.conf)");
  var inv = bodyPos(F.restoreTile, "restoreInventory(nb, snap)");
  ok(
    "restoreTile 在 configured 之后还原库存",
    inv >= 0 && (conf < 0 || inv > conf),
    "restoreTile: 先 setBlock → 血量 → configured(null, snap.conf) → restoreInventory(nb, snap)",
    "configured 位置=" + conf + "，restoreInventory 位置=" + inv + "（" + fnLabel(F.restoreTile) + "）"
  );
})();
(function () {
  var ic = bodyPos(F.restoreInventory, "b.items.clear()");
  var is = bodyPos(F.restoreInventory, "b.items.set(");
  var lc = bodyPos(F.restoreInventory, "b.liquids.clear()");
  var ls = bodyPos(F.restoreInventory, "b.liquids.set(");
  ok(
    "restoreInventory 先清空再逐项 set",
    ic >= 0 && is > ic && lc >= 0 && ls > lc,
    "items.clear() 早于 items.set(...)，liquids.clear() 早于 liquids.set(...)（放回去的方块里不该留原来残余）",
    "items.clear=" + ic + " items.set=" + is + " liquids.clear=" + lc + " liquids.set=" + ls +
      "（" + fnLabel(F.restoreInventory) + "）"
  );
})();
ok(
  "ui 说明提到库存还原与持续监控（无时间窗）",
  UI_SRC.ok && UI_SRC.text.indexOf("物品与液体") >= 0 && UI_SRC.text.indexOf("无时间窗限制") >= 0,
  "gtb-ui.js 的 firstBreak 说明要有「物品与液体」与「无时间窗限制」（用户能看到行为边界）",
  UI_SRC.ok
    ? "ui 说明缺「物品与液体」或「无时间窗限制」（" + whereIn(UI_SRC, "behaviorRow") + "）"
    : "读不到 " + UI_SRC.rel + "：" + UI_SRC.err
);


// ================================================================ 9. 拆除刚开始就判 + 原建筑还原
section("拆除开始就判与还原原方块");

(function () {
  var need = ["onBuildBegin", "firstBreakBegin", "breakSnapshot", "isConstructBlock", "placeBlock"];
  var miss = [];
  for (var i = 0; i < need.length; i++) if (F[need[i]] == null) miss.push(need[i]);
  ok(
    "拆除早判 / 还原原方块的新函数都在",
    miss.length === 0,
    "onBuildBegin / firstBreakBegin / breakSnapshot / isConstructBlock / placeBlock 五个函数都要在",
    miss.length ? "缺函数：" + miss.join(", ") : ""
  );
})();
ok(
  "onBuildBegin 四道早退",
  F.onBuildBegin != null &&
    inBody(F.onBuildBegin, "isAuthority()") &&
    inBody(F.onBuildBegin, "inEditor()") &&
    inBody(F.onBuildBegin, "e.breaking !== true") &&
    inBody(F.onBuildBegin, "!cfg0.enable"),
  "onBuildBegin: 非权威 / 编辑器 / 不是拆除 / 总开关关（或行为关）都直接 return",
  F.onBuildBegin == null
    ? "main.js 里没有 function onBuildBegin("
    : "onBuildBegin 缺 isAuthority() / inEditor() / e.breaking !== true / !cfg0.enable 之一（" + fnLabel(F.onBuildBegin) + "）"
);
ok(
  "onBuildBegin 交给 firstBreakBegin 判",
  F.onBuildBegin != null && inBody(F.onBuildBegin, "firstBreakBegin(e, p)"),
  "拆的时候用 e.unit.getPlayer() 拿人，再调 firstBreakBegin(e, p)（判据全在 firstBreakBegin 里）",
  "onBuildBegin 里找不到 firstBreakBegin(e, p)（" + fnLabel(F.onBuildBegin) + "）"
);
ok(
  "bindEvents 订阅了 BlockBuildBeginEvent",
  F.bindEvents != null &&
    inBody(F.bindEvents, "ET.BlockBuildBeginEvent") &&
    inBody(F.bindEvents, "onBuildBegin(e)"),
  "Events.on(ET.BlockBuildBeginEvent, ...) → onBuildBegin()（拆除行为在「刚开始」就判，不等拆完）",
  F.bindEvents == null
    ? "main.js 里没有 function bindEvents("
    : "bindEvents 里缺 ET.BlockBuildBeginEvent 或 onBuildBegin(e)（" + fnLabel(F.bindEvents) + "）"
);
ok(
  "firstBreakBegin 要求当前方块是 ConstructBlock",
  F.firstBreakBegin != null &&
    inBody(F.firstBreakBegin, "isConstructBlock(cb)") &&
    inBody(F.firstBreakBegin, "breakSnapshot(t, cb)"),
  "begin 事件里 tile.build 已经是 ConstructBlock：先 isConstructBlock(cb) 守住，再用 breakSnapshot(t, cb) 取原方块",
  "firstBreakBegin 里缺 isConstructBlock(cb) 或 breakSnapshot(t, cb)（" + fnLabel(F.firstBreakBegin) + "）"
);
(function () {
  var snap = bodyPos(F.firstBreakBegin, "breakSnapshot(t, cb)");
  var guard = bodyPos(F.firstBreakBegin, "isConstructBlock(cb)");
  ok(
    "firstBreakBegin 先确认 ConstructBlock 再取快照",
    guard >= 0 && snap > guard,
    "isConstructBlock(cb) 判断在前，breakSnapshot(t, cb) 在后（不是 ConstructBlock 时不要乱取快照）",
    "isConstructBlock 位置=" + guard + "，breakSnapshot 位置=" + snap + "（" + fnLabel(F.firstBreakBegin) + "）"
  );
})();
ok(
  "firstBreakBegin 用 firstBreak 的处罚理由",
  F.firstBreakBegin != null && inBody(F.firstBreakBegin, "punish(p, LIB.REASON.firstBreak)"),
  "punish(p, LIB.REASON.firstBreak)（与 End 兜底同一条行为理由，设置里还是同一个开关）",
  "firstBreakBegin 里没有 punish(p, LIB.REASON.firstBreak)（" + fnLabel(F.firstBreakBegin) + "）"
);
(function () {
  var reg = bodyPos(F.firstBreakBegin, "GTB_BREAK[key] =");
  var back = bodyPos(F.firstBreakBegin, "restoreTile(t, snap, true)");
  var del = bodyPos(F.firstBreakBegin, "delete GTB_BREAK[key]");
  ok(
    "先登记 GTB_BREAK，再原地撤销拆除",
    reg >= 0 && back > reg && (del < 0 || del > back),
    "GTB_BREAK[key] = { snap, name } → restoreTile(t, snap, true)；放回成功后再 delete（失败则留给 End 事件兜底）",
    "登记位置=" + reg + "，restoreTile 位置=" + back + "，delete 位置=" + del + "（" + fnLabel(F.firstBreakBegin) + "）"
  );
})();
ok(
  "breakSnapshot 从 ConstructBlock 里取原方块与原建筑",
  F.breakSnapshot != null &&
    inBody(F.breakSnapshot, "cb.previous") &&
    inBody(F.breakSnapshot, "cb.prevBuild") &&
    inBody(F.breakSnapshot, "get(0)"),
  "breakSnapshot: block = cb.previous，旧建筑 = cb.prevBuild.get(0)（team / rotation / config() / healthf() / 库存都从旧建筑取）",
  F.breakSnapshot == null
    ? "main.js 里没有 function breakSnapshot("
    : "breakSnapshot 里缺 cb.previous / cb.prevBuild.get(0)（" + fnLabel(F.breakSnapshot) + "）"
);
ok(
  "breakSnapshot 遇到 air 当没取到",
  F.breakSnapshot != null &&
    inBody(F.breakSnapshot, "Blocks.air") &&
    inBody(F.breakSnapshot, "snap.block == null"),
  "ConstructBlock.previous 默认是 Blocks.air：先把它当 null，再 return null（宁可交给 End 兜底，也不放回一个空壳）",
  "breakSnapshot 里没有 Blocks.air → null 的守卫（" + fnLabel(F.breakSnapshot) + "）"
);
(function () {
  var cur = bodyPos(F.restoreTile, "isConstructBlock(cur)");
  var place = bodyPos(F.restoreTile, "placeBlock(t, snap)");
  ok(
    "restoreTile 允许覆盖正在拆的 ConstructBlock",
    cur >= 0 && place > cur && inBody(F.restoreTile, "allowConstruct === true"),
    "restoreTile(t, snap, allowConstruct)：allowConstruct===true 且当前是 ConstructBlock 时才允许覆盖，其余情况仍只在空位放",
    "isConstructBlock(cur) 位置=" + cur + "，placeBlock 位置=" + place + "（" + fnLabel(F.restoreTile) + "）"
  );
})();
ok(
  "placeBlock 联机走 setNet、落不下去退回 setBlock",
  F.placeBlock != null &&
    inBody(F.placeBlock, "t.setNet(") &&
    inBody(F.placeBlock, "t.setBlock(") &&
    inBody(F.placeBlock, "net.active()"),
  "placeBlock: net.active() 时 t.setNet(block, team, rot)（Call.setTile 才会同步给客户端），t.block() 没变就退回 t.setBlock(...)",
  F.placeBlock == null
    ? "main.js 里没有 function placeBlock("
    : "placeBlock 里缺 t.setNet( / t.setBlock( / net.active()（" + fnLabel(F.placeBlock) + "）"
);
(function () {
  var con = bodyPos(F.firstBreakCheck, "isConstructBlock(cur)");
  var snap = bodyPos(F.firstBreakCheck, "tileSnapshot(t)");
  ok(
    "firstBreakCheck 遇到 ConstructBlock 不重复处置",
    con >= 0 && (snap < 0 || con < snap),
    "firstBreakCheck: 当前是 ConstructBlock 说明拆除中途，交给 GTB_BREAK 那条路，直接 return",
    "isConstructBlock 位置=" + con + "，tileSnapshot 位置=" + snap + "（" + fnLabel(F.firstBreakCheck) + "）"
  );
})();
(function () {
  var look = bodyPos(F.onBuildEnd, "GTB_BREAK[");
  var brk = bodyPos(F.onBuildEnd, "firstBreakCheck(");
  ok(
    "onBuildEnd 先查 GTB_BREAK，再走 firstBreakCheck",
    look >= 0 && brk > look && bodyPos(F.onBuildEnd, "delete GTB_BREAK[kEnd]") >= 0,
    "breaking 分支：先查 GTB_BREAK[kEnd]（begin 时已判过），有就 Core.app.post 还原再 return；没有才落到 firstBreakCheck",
    "GTB_BREAK 位置=" + look + "，firstBreakCheck 位置=" + brk + "（" + fnLabel(F.onBuildEnd) + "）"
  );
})();
(function () {
  var decl = clean.indexOf("var GTB_BREAK = {};");
  var resets = 0;
  var at = -1;
  while ((at = clean.indexOf("GTB_BREAK = {};", at + 1)) >= 0) resets++;
  ok(
    "GTB_BREAK 有声明并在换图时重置",
    decl >= 0 && resets >= 2,
    "var GTB_BREAK = {}; 声明一处，WorldLoadEvent 回调里再 GTB_BREAK = {};（换图不带着上一张图的记录）",
    "声明位置=" + decl + "，赋值次数=" + resets
  );
})();
ok(
  "onBuildBegin 定义在 onBuildEnd 之前",
  clean.indexOf("function onBuildBegin(") >= 0 &&
    clean.indexOf("function onBuildBegin(") < clean.indexOf("function onBuildEnd("),
  "onBuildBegin 放在 onBuildEnd 前面（读代码时先看到「拆的一开始」，再看到「拆完的兜底」）",
  "onBuildBegin 位置=" + clean.indexOf("function onBuildBegin(") +
    "，onBuildEnd 位置=" + clean.indexOf("function onBuildEnd(")
);

// ================================================================ 10. v0.2.0 权限、AI 队伍豁免、反脚本与 Tab 黑名单页面
section("权限豁免、AI队伍、反脚本与专用界面");

ok(
  "eachPlayer 委托给 seqIter 且不直接调用 seqGet",
  F.eachPlayer != null && inBody(F.eachPlayer, "seqIter(") && !inBody(F.eachPlayer, "seqGet("),
  "eachPlayer 复用 seqIter(seq, fn)（消除 Players 遍历的热路径异常）",
  F.eachPlayer == null ? "没找到 function eachPlayer(" : "eachPlayer 未复用 seqIter 或仍含 seqGet"
);

(function () {
  var tPos = bodyPos(F.stepReactor, "isTrustedOwner(");
  var disPos = bodyPos(F.stepReactor, "setEnabled(b, false)");
  ok(
    "stepReactor 先判受信任建造者再停用",
    F.stepReactor != null && tPos >= 0 && disPos > tPos,
    "isTrustedOwner(...) 在 setEnabled(b, false) 之前，房主/管理员的钍堆不会被停用",
    "isTrustedOwner=" + tPos + "，setEnabled(false)=" + disPos
  );
})();

(function () {
  var tPos = bodyPos(F.handleBlastGen, "isTrustedOwner(");
  var disPos = bodyPos(F.handleBlastGen, "setEnabled(b, false)");
  ok(
    "handleBlastGen 先判受信任建造者再停用",
    F.handleBlastGen != null && tPos >= 0 && disPos > tPos,
    "isTrustedOwner(...) 在 setEnabled(b, false) 之前",
    "isTrustedOwner=" + tPos + "，setEnabled(false)=" + disPos
  );
})();

(function () {
  var trPos = bodyPos(F.checkVirus, "isTrusted(");
  var ownPos = bodyPos(F.checkVirus, "isTrustedOwner(");
  var disPos = bodyPos(F.checkVirus, "disableLogic(b)");
  ok(
    "checkVirus 先判受信任人员再清空逻辑",
    F.checkVirus != null && trPos >= 0 && ownPos >= 0 && disPos > trPos && disPos > ownPos,
    "isTrusted(p) / isTrustedOwner(...) 在 disableLogic(b) 之前",
    "isTrusted=" + trPos + "，isTrustedOwner=" + ownPos + "，disableLogic=" + disPos
  );
})();

var humanGuarded = ["stepReactor", "stepGen", "handleBlastGen", "stepLogic", "checkVirus", "checkReactorNear"];
for (var hi = 0; hi < humanGuarded.length; hi++) {
  var hn = humanGuarded[hi];
  ok(
    hn + " 检查 isHumanTeam(",
    F[hn] != null && inBody(F[hn], "isHumanTeam("),
    hn + " 开头忽略无真人玩家的 AI 队伍",
    F[hn] == null ? "缺函数 " + hn : hn + " 缺 isHumanTeam("
  );
}

ok(
  "noteInteract 使用 LIB.interactAction(n, count, warn) 且移除 60 秒进服盲区",
  F.noteInteract != null &&
    inBody(F.noteInteract, "LIB.interactAction(") &&
    inBody(F.noteInteract, "cfg0.thInteractWarn") &&
    !inBody(F.noteInteract, "60000"),
  "noteInteract 走 LIB.interactAction 传入 cfg0.thInteractWarn 区分 warn/ban，且无 < 60000 盲区",
  F.noteInteract == null ? "缺 noteInteract" : "noteInteract 未传入 thInteractWarn 或仍含 60000"
);

ok(
  "gtb-ui.js 使用简化规则名称并接入 infoIcon 悬浮提示",
  UI_SRC.ok &&
    UI_SRC.text.indexOf("反脚本") >= 0 &&
    UI_SRC.text.indexOf("反病毒") >= 0 &&
    UI_SRC.text.indexOf("反炸图") >= 0 &&
    UI_SRC.text.indexOf("反点火") >= 0 &&
    UI_SRC.text.indexOf("反尸位") >= 0 &&
    UI_SRC.text.indexOf("反拆家") >= 0 &&
    UI_SRC.text.indexOf("thInteractWarn") >= 0 &&
    UI_SRC.text.indexOf("infoIcon(") >= 0,
  "gtb-ui.js 包含反脚本/反病毒/反炸图/反点火/反尸位/反拆家、thInteractWarn 输入项与 infoIcon 提示",
  "gtb-ui.js 缺少规则名称、thInteractWarn 或 infoIcon"
);

ok(
  "支持多语言 Core.bundle 桥接、原版取色盘、原版色卡与配色组合",
  clean.indexOf("LIB.setTranslator(") >= 0 &&
    clean.indexOf("Vars.ui.picker") >= 0 &&
    UI_SRC.ok &&
    UI_SRC.text.indexOf("VANILLA_SWATCHES") >= 0 &&
    UI_SRC.text.indexOf("COLOR_PRESETS") >= 0 &&
    UI_SRC.text.indexOf("API.pickColor") >= 0,
  "main.js 注册 Core.bundle translator 与 Vars.ui.picker；gtb-ui.js 接入 VANILLA_SWATCHES / COLOR_PRESETS / API.pickColor",
  "缺少 bundle translator、Vars.ui.picker 或色卡/组合"
);

ok(
  "gtb-ui.js 导出 buildBlacklist 且 main.js 注册 Tab 黑名单按钮",
  UI_SRC.ok &&
    /module\.exports\s*=\s*\{[^}]*buildBlacklist\s*:/.test(UI_SRC.text) &&
    F.registerTabMenu != null &&
    inBody(F.registerSettings, "registerTabMenu("),
  "gtb-ui.js 导出 buildBlacklist；main.js 定义 registerTabMenu 并在 registerSettings 调用",
  "buildBlacklist 导出或 registerTabMenu 缺失"
);

ok(
  "设置弹窗与黑名单弹窗支持 ESC（closeOnBack）退出",
  F.openGtbDialog != null &&
    inBody(F.openGtbDialog, "closeOnBack(") &&
    F.openBlacklistDialog != null &&
    inBody(F.openBlacklistDialog, "closeOnBack("),
  "openGtbDialog 与 openBlacklistDialog 均调用 d.closeOnBack()",
  "openGtbDialog 或 openBlacklistDialog 缺少 closeOnBack("
);

// ================================================================ 11. v0.3.0 从机反熊、排版与设置入口交互护栏
section("v0.3.0 从机反熊与设置交互");

ok(
  "设置分类宿主 GTB.catHost 与暂停窗宿主 GTB.uiHost 隔离且打开设置自动刷新",
  clean.indexOf("catHost:") >= 0 &&
    F.buildCategory != null &&
    inBody(F.buildCategory, "GTB.catHost = t") &&
    inBody(F.buildCategory, "Vars.ui.settings.shown") &&
    F.buildSettingsTable != null &&
    !inBody(F.buildSettingsTable, "GTB.uiHost = t") &&
    inBody(F.buildSettingsTable, "invalidateHierarchy(") &&
    F.openGtbDialog != null &&
    inBody(F.openGtbDialog, "GTB.uiHost = host") &&
    clean.indexOf("runSettings(GTB.catHost)") >= 0 &&
    UI_SRC.ok &&
    UI_SRC.text.indexOf("SETTINGS_HOST") >= 0 &&
    UI_SRC.text.indexOf("API.rebuild(SETTINGS_HOST)") >= 0,
  "catHost 与 uiHost 隔离，settings.shown 刷新，buildSettingsTable 触发 invalidateHierarchy()，gtb-ui 传递 SETTINGS_HOST",
  "设置入口宿主隔离或刷新护栏缺失"
);

ok(
  "从机反熊（clientAntiGrief）核心检测、队列发送、图标展开与界面排版契约",
  F.isClientGuard != null &&
    F.clientTrigger != null &&
    F.drainChatQueue != null &&
    inBody(F.drainChatQueue, "Call.sendChatMessage(") &&
    F.formatIcons != null &&
    inBody(F.formatIcons, ":zoom:") &&
    inBody(F.formatIcons, ":planeOutline:") &&
    inBody(F.formatIcons, ":add:") &&
    UI_SRC.ok &&
    UI_SRC.text.indexOf("buildClientTab") >= 0 &&
    UI_SRC.text.indexOf(":add:") >= 0 &&
    UI_SRC.text.indexOf("perP = 2") >= 0 &&
    UI_SRC.text.indexOf('? "● " : ""') < 0,
  "isClientGuard / clientTrigger / drainChatQueue / formatIcons 与 gtb-ui buildClientTab / :add: / perP=2 就位且无选中圆点前缀",
  "从机反熊或排版护栏缺失"
);

// ================================================================ 12. v0.3.1 每秒掉帧优化、从机管理员切队与非房主语言提示
section("v0.3.1 性能优化与切队/语言提示");

ok(
  "stepLogic 缓存代码、isVirusCode 快速拒检、watchKind 缓存方块类型、tick 250ms 提前早退、playerByUuid 空串早退",
  clean.indexOf("GTB_LOGIC_CODE") >= 0 &&
    F.stepLogic != null &&
    inBody(F.stepLogic, "GTB_LOGIC_CODE[key]") &&
    F.isVirusCode != null &&
    inBody(F.isVirusCode, 'indexOf("@this")') &&
    F.watchKind != null &&
    inBody(F.watchKind, "BLOCK_KIND_CACHE") &&
    F.tick != null &&
    bodyPos(F.tick, "now - GTB.lastTick < 250") >= 0 &&
    bodyPos(F.tick, "now - GTB.lastTick < 250") < bodyPos(F.tick, "isAuthority()") &&
    F.playerByUuid != null &&
    inBody(F.playerByUuid, 'if (uuid === "") return null;'),
  "stepLogic 代码缓存 + isVirusCode 快速拒检 + watchKind 方块类型缓存 + tick 250ms 在 isAuthority 之前 + playerByUuid 空串早退",
  "v0.3.1 性能优化护栏缺失"
);

ok(
  "从机管理员直接切队、@team 指令、Tab 在线玩家切队弹窗与非房主语言进服提示",
  F.isLocalClientAdmin != null &&
    F.canSwitchTeam != null &&
    F.switchPlayerTeam != null &&
    inBody(F.switchPlayerTeam, "Call.adminRequest(") &&
    inBody(F.switchPlayerTeam, "switchTeam") &&
    inBody(F.clientTrigger, '"switchTeam"') &&
    inBody(F.drainChatQueue, "switchPlayerTeam(") &&
    F.openTeamPickerDialog != null &&
    inBody(F.openTeamPickerDialog, "closeOnBack(") &&
    F.hostLocale != null &&
    F.notifyHost != null &&
    F.checkHostLocaleMismatch != null &&
    inBody(F.checkHostLocaleMismatch, "LIB.localeMatches(") &&
    inBody(F.checkHostLocaleMismatch, "notifyHost(") &&
    inBody(F.onJoin, "checkHostLocaleMismatch(") &&
    LIB_SRC.ok &&
    LIB_SRC.text.indexOf('"@team derelict"') >= 0 &&
    UI_SRC.ok &&
    UI_SRC.text.indexOf("langMismatchNotice") >= 0 &&
    UI_SRC.text.indexOf("openTeamPicker") >= 0,
  "switchPlayerTeam / openTeamPickerDialog / checkHostLocaleMismatch 与默认 @team derelict / langMismatchNotice / openTeamPicker 就位",
  "从机管理员切队或非房主语言提示契约缺失"
);

ok(
  "targetOf 对从机反熊不受服务端 watch 列表阻断，支持 lastAccessed 兜底，以及 4 种石油储罐通入矿渣反点火拦截",
  F.targetOf != null &&
    inBody(F.targetOf, "isClientGuard()") &&
    F.playerByLastAccessed != null &&
    inBody(F.playerByLastAccessed, "lastAccessed") &&
    F.isLiquidTankName != null &&
    inBody(F.isLiquidTankName, '"liquid-container"') &&
    inBody(F.isLiquidTankName, '"liquid-tank"') &&
    inBody(F.isLiquidTankName, '"reinforced-liquid-container"') &&
    inBody(F.isLiquidTankName, '"reinforced-liquid-tank"') &&
    F.findSlagFeederForOilTank != null &&
    inBody(F.findSlagFeederForOilTank, "Liquids.oil") &&
    inBody(F.findSlagFeederForOilTank, "Liquids.slag") &&
    inBody(F.findSlagFeederForOilTank, "getLiquidDestination") &&
    F.stepOilTank != null &&
    inBody(F.watchStep, "stepOilTank("),
  "targetOf 放行 isClientGuard；playerByLastAccessed 读取 lastAccessed；isLiquidTankName 覆盖 4 种储罐且 watchStep 调 stepOilTank",
  "targetOf / lastAccessed / 4 种石油储罐矿渣反点火契约缺失"
);

ok(
  "全链路防重复提醒（队友协同/区域冷却/单局语言提示/广播节流）与可选自动 /vote y",
  F.onPeerChat != null &&
    inBody(F.bindEvents, "ET.PlayerChatEvent") &&
    F.scanVoteChat != null &&
    F.tryQueueAutoVoteYes != null &&
    inBody(F.tryQueueAutoVoteYes, '"/vote y"') &&
    inBody(F.checkHostLocaleMismatch, "GTB_LOCALE_NOTICED") &&
    F.broadcastThrottled != null &&
    inBody(F.checkReactorNear, "broadcastThrottled(") &&
    UI_SRC.ok &&
    UI_SRC.text.indexOf("clientAutoVoteYes") >= 0,
  "onPeerChat / PlayerChatEvent / scanVoteChat / tryQueueAutoVoteYes('/vote y') / GTB_LOCALE_NOTICED / broadcastThrottled / clientAutoVoteYes 就位",
  "防重复提醒或自动 /vote y 契约缺失"
);

ok(
  "onConfig 纳入首动反拆家且汇报进服玩家首次操控（reportFirstAction / firstActionNotice）",
  F.reportFirstAction != null &&
    inBody(F.reportFirstAction, "LIB.textFirstAction(") &&
    inBody(F.onConfig, "cfg0.bh.firstBreak === true") &&
    inBody(F.onConfig, "reportFirstAction(") &&
    inBody(F.onBuildEnd, "reportFirstAction(") &&
    inBody(F.bindEvents, "reportFirstAction(") &&
    UI_SRC.ok &&
    UI_SRC.text.indexOf("firstActionNotice") >= 0,
  "onConfig 判 firstBreak，reportFirstAction 在建/拆/改配置/控单位/指挥处汇报，gtb-ui 提供 firstActionNotice 开关",
  "首动改配置或首次操控汇报契约缺失"
);

ok(
  "规则放行自己（exemptSelf）开关与从机自测/冷却日志契约",
  F.isTrusted != null &&
    inBody(F.isTrusted, "cfg().exemptSelf === false") &&
    F.isTrustedOwner != null &&
    inBody(F.isTrustedOwner, "owner.self === true") &&
    F.clientTrigger != null &&
    inBody(F.clientTrigger, "cfg0.exemptSelf !== false") &&
    inBody(F.clientTrigger, '"cooldown"') &&
    UI_SRC.ok &&
    UI_SRC.text.indexOf("exemptSelf") >= 0,
  "isTrusted / isTrustedOwner / clientTrigger 支持 exemptSelf=false 且记录 cooldown 跳过日志，gtb-ui 提供 exemptSelf 开关",
  "exemptSelf 或冷却日志契约缺失"
);

ok(
  "从机反熊瞬移拆除危险建筑（clientTeleportBreak）契约",
  F.queueClientTeleportBreak != null &&
    F.stepClientTeleportBreak != null &&
    inBody(F.stepReactor, "queueClientTeleportBreak(") &&
    inBody(F.handleBlastGen, "queueClientTeleportBreak(") &&
    inBody(F.checkReactorNear, "queueClientTeleportBreak(") &&
    inBody(F.tick, "stepClientTeleportBreak(") &&
    inBody(F.drainChatQueue, "client chat sent:") &&
    UI_SRC.ok &&
    UI_SRC.text.indexOf("clientTeleportBreak") >= 0,
  "queueClientTeleportBreak / stepClientTeleportBreak 覆盖钍反与爆混发电机，tick 驱动且带发送日志，gtb-ui 提供 clientTeleportBreak 开关",
  "clientTeleportBreak 契约缺失"
);

(function () {
  var libExports = require(path.join(ROOT, "GriefToBan", "scripts", "gtb-lib.js"));
  var missing = [];
  var reMain = /\bLIB\.([A-Za-z0-9_]+)/g;
  var mMain;
  while ((mMain = reMain.exec(clean)) !== null) {
    if (mMain[1] !== "isVirusProbe" && libExports[mMain[1]] === undefined && missing.indexOf("LIB." + mMain[1]) < 0) {
      missing.push("LIB." + mMain[1]);
    }
  }
  if (UI_SRC.ok) {
    var reUi = /\bL\.([A-Za-z0-9_]+)/g;
    var mUi;
    while ((mUi = reUi.exec(UI_SRC.text)) !== null) {
      if (libExports[mUi[1]] === undefined && missing.indexOf("L." + mUi[1]) < 0) {
        missing.push("L." + mUi[1]);
      }
    }
  }
  ok(
    "main.js / gtb-ui.js 引用的 LIB.* / L.* 均已在 gtb-lib.js 导出",
    missing.length === 0,
    "0 个未导出属性",
    missing.length === 0 ? "0 个" : missing.join(", ")
  );
})();

(function () {
  // 检查 GriefToBan/scripts/*.js 不含正则字面量（Rhino v160.7 会 FAILED ASSERTION）
  var jsFiles = ["gtb-lib.js", "gtb-ui.js", "main.js"];
  var hits = [];
  for (var ji = 0; ji < jsFiles.length; ji++) {
    var fp = path.join(ROOT, "GriefToBan", "scripts", jsFiles[ji]);
    if (!fs.existsSync(fp)) continue;
    var src = stripComments(fs.readFileSync(fp, "utf8"));
    // 去掉字符串字面量后再找 /.../（不含 // 与 /=）
    var noStr = src.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
    var reLit = /(?:^|[=(!,?:;\[{&\s])\/[^/*\n][^/\n]*\/[gimuy]*/g;
    var m = reLit.exec(noStr);
    if (m) hits.push(jsFiles[ji] + ":" + lineAt(src, m.index));
  }
  ok(
    "GriefToBan/scripts/*.js 无正则字面量",
    hits.length === 0,
    "Rhino 禁止正则字面量 /.../",
    hits.length === 0 ? "0 处" : hits.join(", ")
  );
})();

// ================================================================ 汇总
function summary() {
  var names = Object.keys(stats);
  for (var i = 0; i < names.length; i++) {
    var s = stats[names[i]];
    console.log(
      (s.failed === 0 ? "[ok]   " : "[FAIL] ") + names[i] + ": " + s.passed + " passed" +
      (s.failed ? ", " + s.failed + " failed" : "")
    );
  }
  for (var ni = 0; ni < notes.length; ni++) {
    console.log("NOTE: " + notes[ni]);
  }
  if (failures.length === 0) {
    console.log("GTB perf static: " + passed + " passed");
    return 0;
  }
  console.log("");
  for (var fi2 = 0; fi2 < failures.length; fi2++) {
    var f = failures[fi2];
    console.log("FAIL [" + f.section + "] " + f.name);
    console.log("  expected: " + f.expected);
    console.log("  actual:   " + f.actual);
  }
  console.log("");
  console.log("GTB perf static: FAILED (" + failures.length + " failed, " + passed + " passed)");
  return 1;
}

process.exit(summary());
