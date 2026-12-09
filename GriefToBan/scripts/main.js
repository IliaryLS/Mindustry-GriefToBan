// Grief to Ban · 游戏绑定层
// 纯 JS + Rhino，无 Java。逻辑/文案在 gtb-lib.js，设置在 gtb-ui.js。
// 编码约束：ES5（var/function），禁止正则字面量，所有可能被无头环境拒绝的调用都包 try。

var LIB = require("gtb-lib");

var UIMOD = null;
try { UIMOD = require("gtb-ui"); } catch (uiErr) { UIMOD = null; }

var Vars = Packages.mindustry.Vars;
var Events = Packages.arc.Events;
var ET = Packages.mindustry.game.EventType;
var Core = Packages.arc.Core;
var Pal = Packages.mindustry.graphics.Pal;
var Color = Packages.arc.graphics.Color;
var Team = Packages.mindustry.game.Team;
var Call = Packages.mindustry.gen.Call;
var Log = Packages.arc.util.Log;
var Items = Packages.mindustry.content.Items;
var Liquids = null;
try { Liquids = Packages.mindustry.content.Liquids; } catch (eLq) { Liquids = null; }

var SYS_CLS = null;
try { SYS_CLS = Packages.java.lang.System; } catch (eSys) { SYS_CLS = null; }
var LOGIC_BUILD_CLS = null;
try { LOGIC_BUILD_CLS = Packages.mindustry.world.blocks.logic.LogicBlock.LogicBuild; } catch (eLB) { LOGIC_BUILD_CLS = null; }
var LOGIC_BLOCK_CLS = null;
try { LOGIC_BLOCK_CLS = Packages.mindustry.world.blocks.logic.LogicBlock; } catch (eLK) { LOGIC_BLOCK_CLS = null; }
var ADMIN_ACTION_CLS = null;
try { ADMIN_ACTION_CLS = Packages.mindustry.net.Packets.AdminAction; } catch (eAA) { ADMIN_ACTION_CLS = null; }
var BLOCK_KIND_CACHE = {};
var GTB_LOGIC_CODE = {};

function bundleTr(key, fallback) {
    try {
        if (Core != null && Core.bundle != null && Core.bundle.has(key)) {
            return String(Core.bundle.get(key));
        }
    } catch (e) { }
    return fallback;
}

try { LIB.setTranslator(bundleTr); } catch (eTr) { }

var GTB = {
    cfg: null,
    win: null,
    banned: {},
    watched: {},
    joinedAt: {},
    afk: {},
    builders: {},
    origTeam: {},
    vote: null,
    vanBan: {},
    interactWarned: {},
    update: null,
    lastTick: 0,
    lastScan: 0,
    uiHost: null,
    catHost: null,
    listHost: null,
    listDialog: null,
    registered: false,
    tabHooked: false
};

// ---------------------------------------------------------------- 设置读写

var DEF = {};
DEF[LIB.KEYS.enable] = LIB.DEFAULTS.enable;
DEF[LIB.KEYS.vanillaBan] = LIB.DEFAULTS.vanillaBan;
DEF[LIB.KEYS.langMode] = LIB.DEFAULTS.langMode;
DEF[LIB.KEYS.langs] = LIB.DEFAULTS.langs;
DEF[LIB.KEYS.blacklist] = "[]";
DEF[LIB.KEYS.watch] = "[]";
DEF[LIB.KEYS.bh] = LIB.dumpBehaviors(LIB.DEFAULTS.bh);
DEF[LIB.KEYS.thInteractCount] = LIB.DEFAULTS.thInteractCount;
DEF[LIB.KEYS.thInteractWarn] = LIB.DEFAULTS.thInteractWarn;
DEF[LIB.KEYS.thInteractWindow] = LIB.DEFAULTS.thInteractWindow;
DEF[LIB.KEYS.thReactorNear] = LIB.DEFAULTS.thReactorNear;
DEF[LIB.KEYS.afkMinutes] = LIB.DEFAULTS.afkMinutes;
DEF[LIB.KEYS.votekick] = LIB.DEFAULTS.votekick;
DEF[LIB.KEYS.updateCheck] = LIB.DEFAULTS.updateCheck;
DEF[LIB.KEYS.repo] = LIB.DEFAULTS.repo;
DEF[LIB.KEYS.theme] = LIB.DEFAULTS.theme;
DEF[LIB.KEYS.emph] = LIB.DEFAULTS.emph;
DEF[LIB.KEYS.clientAntiGrief] = LIB.DEFAULTS.clientAntiGrief;
DEF[LIB.KEYS.clientCmds] = LIB.dumpStringArray(LIB.DEFAULTS.clientCmds);
DEF[LIB.KEYS.clientCooldown] = LIB.DEFAULTS.clientCooldown;
DEF[LIB.KEYS.clientAdminSwitch] = LIB.DEFAULTS.clientAdminSwitch;
DEF[LIB.KEYS.clientAutoVoteYes] = LIB.DEFAULTS.clientAutoVoteYes;
DEF[LIB.KEYS.langMismatchNotice] = LIB.DEFAULTS.langMismatchNotice;
DEF[LIB.KEYS.firstActionNotice] = LIB.DEFAULTS.firstActionNotice;
DEF[LIB.KEYS.exemptSelf] = LIB.DEFAULTS.exemptSelf;
DEF[LIB.KEYS.clientTeleportBreak] = LIB.DEFAULTS.clientTeleportBreak;

function sread(key) {
    var d = DEF[key];
    try {
        if (typeof d === "boolean") return Core.settings.getBool(key, d);
        if (typeof d === "number") return Core.settings.getInt(key, d);
        var v = Core.settings.getString(key, d);
        return v == null ? d : v;
    } catch (e) {
        return d;
    }
}

// 同值不重复写，autosave 攒起来由 tick 最多 1.5 秒落一次盘。
// 原来每次名单变动都 put + 读回 + Core.settings.autosave()（写 287KB settings.bin 并滚动备份），
// 而真机日志里黑名单成对重写（len=106 → len=2）每秒来一次 ⇒ 主线程被磁盘 I/O 拖住。
var GTB_DIRTY = { on: false, at: 0 };

function swrite(key, value) {
    try {
        if (typeof value === "boolean") {
            if (sread(key) === value) return;
            Core.settings.put(key, value);
        } else if (typeof value === "number") {
            if (LIB.toInt(sread(key), -999999) === LIB.toInt(value, 0)) return;
            Core.settings.put(key, LIB.toInt(value, 0));
        } else {
            var s = value == null ? "" : String(value);
            if (String(sread(key)) === s) return;          // 内容没变：不写、不落盘、不记日志
            Core.settings.put(key, s);
            var back = "";
            try { back = Core.settings.getString(key, ""); } catch (e1) { back = ""; }
            if (String(back) !== s) dbg("swrite MISMATCH " + key + " want=" + s.length + " got=" + String(back).length);
            else dbg("swrite " + key + " len=" + String(back).length);
        }
        GTB_DIRTY.on = true;
    } catch (e) {
        logInfo("写设置失败 " + key + "：" + e);
    }
}

function flushSettings(now) {
    if (!GTB_DIRTY.on) return;
    if (now - GTB_DIRTY.at < 1500) return;
    GTB_DIRTY.at = now;
    GTB_DIRTY.on = false;
    try { Core.settings.autosave(); } catch (e9) { }
}

function rebuildMaps() {
    var cfg = GTB.cfg == null ? LIB.readConfig(sread) : GTB.cfg;
    GTB.banned = {};
    for (var i = 0; i < cfg.blacklist.length; i++) {
        var u = LIB.trimStr(cfg.blacklist[i].uuid);
        if (u !== "") GTB.banned[u] = true;
    }
    GTB.watched = {};
    for (var j = 0; j < cfg.watch.length; j++) {
        var w = LIB.trimStr(cfg.watch[j].uuid);
        if (w !== "") GTB.watched[w] = true;
    }
    if (GTB.win == null) GTB.win = new LIB.Window(cfg.thInteractWindow * 1000);
    else GTB.win.winMs = cfg.thInteractWindow * 1000;
}

function reload() {
    GTB.cfg = LIB.readConfig(sread);
    rebuildMaps();
    if (GTB.win == null) GTB.win = new LIB.Window(GTB.cfg.thInteractWindow * 1000);
}

function cfg() {
    if (GTB.cfg == null) reload();
    return GTB.cfg;
}

// ---------------------------------------------------------------- 小工具

// ---------------------------------------------------------------- 调试日志
// 真机排查用：<config>/gtb-debug.log。10 秒一条心跳，名单/处置/停用各记一行。
// 设置界面「维护」段有「打开日志」「诊断」入口。
var GTB_DBG = { file: null, ready: false, lastBeat: 0, lines: 0 };
GTB.stat = { reactors: 0, hot: 0, logic: 0, virus: 0, gens: 0 };

function dbgFile() {
    if (GTB_DBG.ready) return GTB_DBG.file;
    GTB_DBG.ready = true;
    try {
        var dir = Packages.mindustry.Vars.dataDirectory;
        if (dir == null) return null;
        GTB_DBG.file = dir.child("gtb-debug.log");
    } catch (e) { GTB_DBG.file = null; }
    return GTB_DBG.file;
}

// 日志先攒内存、成批落盘：原来每行一次 open/append/close，大图上每秒几十行 ⇒ 主线程 I/O。
// 攒满 40 行或每 500ms 由 tick 冲一次；行数上限仍是 3000。
var GTB_DBG_BUF = { lines: [], at: 0 };

function dbg(msg) {
    try {
        if (GTB_DBG.lines >= 3000) return;
        GTB_DBG.lines = GTB_DBG.lines + 1;
        GTB_DBG_BUF.lines.push(nowMs() + " " + String(msg));
        if (GTB_DBG_BUF.lines.length >= 40) dbgFlush();
    } catch (e) { }
}

function dbgFlush() {
    try {
        if (GTB_DBG_BUF.lines.length === 0) return;
        var s = GTB_DBG_BUF.lines.join("\n") + "\n";
        GTB_DBG_BUF.lines = [];
        GTB_DBG_BUF.at = nowMs();
        var f = dbgFile();
        if (f == null) return;
        f.writeString(s, true);
    } catch (e) { try { GTB_DBG_BUF.lines = []; } catch (e2) { } }
}

function dbgClear() {
    try {
        var f = dbgFile();
        if (f == null) return false;
        try { GTB_DBG_BUF.lines = []; } catch (e0) { }
        f.writeString("", false);
        GTB_DBG.lines = 0;
        dbg("log cleared");
        dbgFlush();
        return true;
    } catch (e) { return false; }
}

function dbgText() {
    try {
        dbgFlush();
        var f = dbgFile();
        if (f == null) return "拿不到 dataDirectory";
        if (!f.exists()) return "还没有日志（gtb-debug.log）";
        return f.readString();
    } catch (e) { return "读日志失败：" + e; }
}

function playerCount() {
    try { return seqSize(Packages.mindustry.gen.Groups.player); } catch (e) { return 0; }
}

// 网络角色：房主 / 单机 / 服务端 vs 连别人服的客户端。真机诊断最需要的一行。
function authInfo() {
    var s = "auth=" + (isAuthority() ? "yes" : "no");
    var n = null;
    try { n = Vars.net; } catch (e) { return s + " net=err"; }
    if (n == null) return s + " net=null";
    try { s = s + " server=" + (n.server() === true ? 1 : 0); } catch (e1) { }
    try { s = s + " active=" + (n.active() === true ? 1 : 0); } catch (e2) { }
    try { s = s + " client=" + (n.client() === true ? 1 : 0); } catch (e3) { s = s + " client=?"; }
    try { s = s + " netServer=" + (Vars.netServer == null ? 0 : 1); } catch (e4) { }
    return s;
}

function diagText() {
    var cfg0 = cfg();
    var out = [];
    out.push("Grief to Ban v" + LIB.VERSION);
    out.push(authInfo());
    out.push("enable=" + (cfg0.enable ? 1 : 0) + " exemptSelf=" + (cfg0.exemptSelf ? 1 : 0) + " vanillaBan=" + (cfg0.vanillaBan ? 1 : 0) + " langMode=" + cfg0.langMode + " langs=" + cfg0.langs);
    out.push("bh=" + LIB.dumpBehaviors(cfg0.bh));
    out.push("blacklist=" + cfg0.blacklist.length + " watch=" + cfg0.watch.length + " vanBan=" + (GTB.vanBan == null ? 0 : seqSize(GTB.vanBan)));
    out.push("players=" + playerCount() + " builds=" + nBuilds());
    out.push("clientGuard=" + (cfg0.clientAntiGrief ? 1 : 0) + " adminSwitch=" + (cfg0.clientAdminSwitch ? 1 : 0) + " autoVoteYes=" + (cfg0.clientAutoVoteYes ? 1 : 0) + " tpBreak=" + (cfg0.clientTeleportBreak ? 1 : 0) + " localAdmin=" + (isLocalClientAdmin() ? 1 : 0) + " cmds=" + (cfg0.clientCmds ? cfg0.clientCmds.length : 0));
    out.push("stat reactors=" + GTB.stat.reactors + " hot=" + GTB.stat.hot + " logic=" + GTB.stat.logic + " virus=" + GTB.stat.virus);
    out.push("settings blacklist len=" + LIB.trimStr(sread(LIB.KEYS.blacklist)).length + " watch len=" + LIB.trimStr(sread(LIB.KEYS.watch)).length);
    var f = dbgFile();
    out.push("log=" + (f == null ? "-" : String(f.absolutePath())));
    return out.join("\n");
}

// 探针/排查用：把内部状态挂到系统属性上，控制台 js 里 System.getProperty 就能读
function expose(key, val) {
    try { Packages.java.lang.System.setProperty(key, String(val)); } catch (e) { }
}

function nBuilds() {
    try { return seqSize(Packages.mindustry.gen.Groups.build); } catch (e) { return 0; }
}

function logInfo(msg) {
    try { Log.info("[GTB] " + msg); } catch (e) { }
}

function logErr(msg) {
    try { Log.err("[GTB] " + msg); } catch (e) { }
}

function broadcast(msg) {
    try { Call.sendMessage(msg); } catch (e) { logInfo(LIB.stripTags(msg)); }
}

var GTB_BCAST_CD = {};

function broadcastThrottled(dedupKey, msg, cdMs) {
    var win = cdMs == null ? 15000 : cdMs;
    var now = nowMs();
    if (dedupKey != null && dedupKey !== "") {
        var prev = GTB_BCAST_CD[dedupKey] || 0;
        if (now - prev < win) {
            dbg("bcast dedup " + dedupKey);
            return false;
        }
        GTB_BCAST_CD[dedupKey] = now;
    }
    broadcast(msg);
    return true;
}

var GTB_LOCALE_NOTICED = {};

function hostLocale() {
    try {
        if (Core != null && Core.settings != null) {
            var s = Core.settings.getString("locale", "default");
            if (s != null) {
                var st = String(s);
                if (st !== "" && st !== "default") return st;
            }
        }
    } catch (e1) { }
    try {
        if (Core != null && Core.bundle != null && Core.bundle.getLocale() != null) {
            var bl = String(Core.bundle.getLocale().toString());
            if (bl !== "") return bl;
        }
    } catch (e2) { }
    try {
        var jl = Packages.java.util.Locale.getDefault();
        if (jl != null) {
            var jls = String(jl.toString());
            if (jls !== "") return jls;
        }
    } catch (e3) { }
    try {
        if (Vars.player != null && Vars.player.locale != null) return String(Vars.player.locale);
    } catch (e4) { }
    return "";
}

function notifyHost(msg) {
    var sent = false;
    try {
        if (Vars.player != null && Vars.player.isLocal() === true) {
            Vars.player.sendMessage(msg);
            sent = true;
        }
    } catch (e) { }
    var plain = LIB.stripTags(msg);
    if (!sent) logInfo(plain);
    dbg("hostNotice: " + plain);
}

function checkHostLocaleMismatch(p) {
    if (p == null || isHost(p)) return false;
    var lk = playerKey(p);
    if (lk !== "" && GTB_LOCALE_NOTICED[lk] === true) return false;
    var hl = hostLocale();
    var pl = "";
    try { pl = p.locale == null ? "" : String(p.locale); } catch (e) { pl = ""; }
    if (hl === "" || pl === "") return false;
    if (!LIB.localeMatches(pl, hl)) {
        if (lk !== "") GTB_LOCALE_NOTICED[lk] = true;
        notifyHost(LIB.textLangMismatch(nameOf(p), pl, hl));
        return true;
    }
    return false;
}

function nowMs() {
    if (SYS_CLS != null) {
        try { return Number(SYS_CLS.currentTimeMillis()); } catch (e0) { }
    }
    try { return new Date().getTime(); } catch (e) { return 0; }
}

// 只有服务端（含单机/房主）能改队伍、封人、发聊天；纯客户端上这些调用会被转发或报错。
function isAuthority() {
    var n = null;
    try { n = Vars.net; } catch (e) { return true; }
    if (n == null) return true;
    var server = false, active = false, client = false;
    try { server = n.server() === true; } catch (e1) { }
    try { active = n.active() === true; } catch (e2) { }
    try { client = n.client() === true; } catch (e3) { }
    if (server) return true;
    if (!active) return true;              // 单机 / 根本没连网
    if (client) return false;              // 连了别人的服：改不了名单、换不了队伍
    return true;                           // 说不清时按房主处理，宁可多记一行日志也别静默失效
}

// 地图编辑器（Rules.editor=true，Rules.java:51）是单人沙盒：没有别人可 grief，
// 方块只是地图数据。以前这套东西在里面照跑（每秒 3 遍全图扫描 + 改 enabled），
// 这就是「启用本模组后进编辑器很慢、长时间未响应」的来源（用户 2026-11-12 报）。
// 编辑器里 tick / onBuildEnd / onConfig 一律不碰世界。
var GTB_EDITOR_SEEN = false;

function inEditor() {
    try {
        var st = Vars.state;
        if (st == null) return false;
        var r = st.rules;
        if (r != null && r.editor === true) { GTB_EDITOR_SEEN = true; return true; }
    } catch (e) { }
    return false;
}

function seqSize(seq) {
    if (seq == null) return 0;
    try {
        var s = seq.size;
        if (typeof s === "number") return s;
    } catch (e) { }
    try { return LIB.toInt(seq.size(), 0); } catch (e2) { return 0; }
}

// EntityGroup 只能顺序遍历：给「需要原始对象」的地方用
function seqEach(seq, fn) {
    var n = seqSize(seq);
    for (var i = 0; i < n; i++) {
        var it = seqGet(seq, i);
        if (it != null) fn(it, i);
    }
}

// Groups.* 在 v160 里是 mindustry.entities.EntityGroup（不是 arc 的 Seq）：
// 只有 size() / index(int) / each(...)（EntityGroup.java:231/235），**没有 get(int)**。
// 这条曾让所有扫描静默空转；更糟的是老写法「先试 seq.get(i)」会给每个元素抛一次
// TypeError 再被 catch 吃掉 —— 大图 8311 个方块 × 每秒 3 遍扫描 ≈ 每秒 2.5 万次异常构造，
// 主线程被吃干净，真机表现就是「进地图编辑器后长时间未响应」（用户 2026-11-12 报）。
// 现在 index() 在前，热路径不再产生任何异常。
function seqGet(seq, i) {
    if (seq == null) return null;
    try { var b2 = seq.index(i); if (b2 != null) return b2; } catch (e2) { }
    try { var a = seq.get(i); if (a != null) return a; } catch (e) { }
    try { var arr = seq.items; if (arr != null && i < arr.length) return arr[i]; } catch (e3) { }
    return null;
}

// 热路径遍历：size 只算一次，循环里只调 index(i)。
function seqIter(seq, fn) {
    if (seq == null || fn == null) return 0;
    var n = seqSize(seq);
    var visited = 0;
    for (var i = 0; i < n; i++) {
        var it = null;
        try { it = seq.index(i); } catch (e) { continue; }
        if (it == null) continue;
        try { fn(it, i); } catch (e2) { logErr("sequence loop: " + e2); }
        visited++;
    }
    return visited;
}

function eachPlayer(fn) {
    var seq = null;
    try { seq = Packages.mindustry.gen.Groups.player; } catch (e) { return; }
    seqIter(seq, fn);
}

function playerByUuid(uuid) {
    uuid = LIB.trimStr(uuid);
    if (uuid === "") return null;
    var found = null;
    eachPlayer(function (p) {
        if (found == null && LIB.trimStr(p.uuid()) === uuid) found = p;
    });
    return found;
}

function uuidOf(p) {
    try { return LIB.trimStr(p.uuid()); } catch (e) { return ""; }
}

function playerIdOf(p) {
    if (p == null) return -1;
    try {
        if (typeof p.id === "function") return LIB.toInt(p.id(), -1);
        if (p.id != null) return LIB.toInt(p.id, -1);
    } catch (e) { }
    return -1;
}

function playerKey(p) {
    var u = uuidOf(p);
    if (u !== "") return u;
    var pid = playerIdOf(p);
    return pid >= 0 ? ("id:" + pid) : "";
}

function playerByOwner(owner) {
    if (owner == null) return null;
    if (LIB.trimStr(owner.uuid) !== "") {
        var op = playerByUuid(owner.uuid);
        if (op != null) return op;
    }
    var pid = owner.pid != null ? LIB.toInt(owner.pid, -1) : -1;
    if (pid < 0) return null;
    var found = null;
    eachPlayer(function (p) {
        if (found == null && playerIdOf(p) === pid) found = p;
    });
    return found;
}

function playerByLastAccessed(b) {
    if (b == null) return null;
    var raw = "";
    try { raw = b.lastAccessed == null ? "" : String(b.lastAccessed); } catch (e) { raw = ""; }
    if (LIB.trimStr(raw) === "") return null;
    var clean = LIB.safeName(raw);
    var byColored = null;
    var byPlain = null;
    eachPlayer(function (p) {
        if (byColored != null) return;
        try {
            if (typeof p.coloredName === "function" && String(p.coloredName()) === raw) {
                byColored = p;
                return;
            }
        } catch (e1) { }
        if (byPlain == null && clean !== "?" && clean !== "" && nameOf(p) === clean) {
            byPlain = p;
        }
    });
    return byColored != null ? byColored : byPlain;
}

function nameOf(p) {
    try { return LIB.safeName(p.name); } catch (e) { return "?"; }
}

function isHost(p) {
    if (p == null) return false;
    try { if (p.isLocal() === true) return true; } catch (e) { }
    try { if (isAuthority() && Vars.player != null && p === Vars.player) return true; } catch (e2) { }
    return false;
}

function isAdmin(p) {
    try { return p.admin === true; } catch (e) { return false; }
}

function isTrusted(p) {
    try {
        if (Vars.player != null && p === Vars.player && cfg().exemptSelf === false) return false;
    } catch (e) { }
    return isHost(p) || isAdmin(p);
}

function isAdminUuid(uuid) {
    var u = LIB.trimStr(uuid);
    if (u === "") return false;
    try {
        if (Vars.netServer == null || Vars.netServer.admins == null) return false;
        var info = Vars.netServer.admins.getInfoOptional(u);
        return info != null && info.admin === true;
    } catch (e) {
        return false;
    }
}

function isTrustedOwner(owner) {
    if (owner == null) return false;
    if (owner.self === true) {
        try { if (cfg().exemptSelf === false) return false; } catch (e) { }
    }
    if (owner.host === true || owner.trusted === true) return true;
    var u = LIB.trimStr(owner.uuid);
    if (u !== "") {
        var op = playerByUuid(u);
        if (op != null) return isTrusted(op);
        return isAdminUuid(u);
    }
    var op2 = playerByOwner(owner);
    return op2 != null ? isTrusted(op2) : false;
}

function recordBuilder(key, p) {
    if (key == null || key === "" || p == null) return;
    var isSelf = false;
    try { isSelf = (Vars.player != null && p === Vars.player); } catch (e) { isSelf = false; }
    GTB.builders[key] = { uuid: uuidOf(p), pid: playerIdOf(p), name: nameOf(p), host: isHost(p), trusted: isTrusted(p), self: isSelf };
}

var GTB_CHAT_QUEUE = [];
var GTB_CLIENT_CD = {};

function replaceAllStr(s, needle, rep) {
    if (s === "" || needle === "") return s;
    var out = "";
    var i = 0;
    while (true) {
        var at = s.indexOf(needle, i);
        if (at < 0) {
            out += s.substring(i);
            break;
        }
        out += s.substring(i, at) + rep;
        i = at + needle.length;
    }
    return out;
}

function iconChar(field, codeName, fallbackChar) {
    try {
        var Ic = Packages.mindustry.gen.Iconc;
        if (Ic != null) {
            if (field != null && Ic[field] != null) return String.fromCharCode(Number(Ic[field]));
            if (codeName != null && Ic.codes != null && Ic.codes.containsKey(codeName)) {
                return String.fromCharCode(Number(Ic.codes.get(codeName)));
            }
        }
    } catch (e) { }
    return fallbackChar;
}

function formatIcons(s) {
    var out = s == null ? "" : String(s);
    if (out.indexOf(":") < 0) return out;
    out = replaceAllStr(out, ":zoom:", iconChar("zoom", "zoom", "\uE88A"));
    out = replaceAllStr(out, ":planeOutline:", iconChar("planeOutline", "plane-outline", "\uE81A"));
    out = replaceAllStr(out, ":plane-outline:", iconChar("planeOutline", "plane-outline", "\uE81A"));
    out = replaceAllStr(out, ":add:", iconChar("add", "add", "\uE813"));
    try {
        if (out.indexOf(":") >= 0) {
            out = String(Packages.mindustry.core.UI.formatIcons(out));
        }
    } catch (e) { }
    return out;
}

function isClientGuard() {
    if (isAuthority()) return false;
    var cfg0 = cfg();
    return cfg0.enable === true && cfg0.clientAntiGrief === true;
}

function isLocalClientAdmin() {
    if (isAuthority()) return false;
    try {
        return Vars.player != null && Vars.player.admin === true;
    } catch (e) {
        return false;
    }
}

function canSwitchTeam(target) {
    if (target == null) return false;
    if (isAuthority()) return true;
    if (!isLocalClientAdmin()) return false;
    try {
        return !isAdmin(target) || target === Vars.player;
    } catch (e) {
        return false;
    }
}

function resolveTeam(teamRef) {
    if (teamRef == null) return Team.derelict;
    if (typeof teamRef === "object" && teamRef.id !== undefined) return teamRef;
    var s = LIB.lower(LIB.trimStr(teamRef));
    if (s === "" || s === "derelict" || s === "spectator") return Team.derelict;
    if (s === "sharded") return Team.sharded;
    if (s === "crux") return Team.crux;
    if (s === "malis") return Team.malis;
    if (s === "green") return Team.green;
    if (s === "blue") return Team.blue;
    if (s === "neoplastic") {
        try { if (Team.neoplastic != null) return Team.neoplastic; } catch (eN) { }
    }
    var n = LIB.toInt(s, -1);
    if (n >= 0 && n < 256) {
        try {
            var t = Team.get(n);
            if (t != null) return t;
        } catch (eG) { }
    }
    return Team.derelict;
}

function findOnlinePlayer(id, uuid) {
    var pid = id == null ? -1 : LIB.toInt(id, -1);
    var u = LIB.trimStr(uuid);
    var byId = null;
    var byUuid = null;
    eachPlayer(function (p) {
        if (pid >= 0 && byId == null && playerIdOf(p) === pid) byId = p;
        if (u !== "" && byUuid == null && uuidOf(p) === u) byUuid = p;
    });
    return byId != null ? byId : byUuid;
}

function switchPlayerTeam(target, teamRef) {
    if (!canSwitchTeam(target)) return false;
    var team = resolveTeam(teamRef);
    try {
        if (isAuthority()) {
            target.team(team);
        } else {
            var act = ADMIN_ACTION_CLS != null ? ADMIN_ACTION_CLS.switchTeam : Packages.mindustry.net.Packets.AdminAction.switchTeam;
            Call.adminRequest(target, act, team);
        }
        dbg("switchTeam target=" + nameOf(target) + " team=" + String(team.name) + " auth=" + isAuthority());
        return true;
    } catch (e) {
        logErr("switchPlayerTeam: " + e);
        return false;
    }
}

function openTeamPickerDialog(id, uuid, displayName) {
    var target = findOnlinePlayer(id, uuid);
    if (target == null || !canSwitchTeam(target)) {
        try {
            if (Vars.ui != null) Vars.ui.showText("Grief to Ban", LIB.tr("gtb.err.noTeamPerm", "没有权限切换该玩家的队伍。"));
        } catch (e0) { }
        return false;
    }
    try {
        var titleName = LIB.safeName(displayName != null && LIB.trimStr(displayName) !== "" ? displayName : nameOf(target));
        var title = LIB.tr("gtb.dialog.switchTeam", "切换队伍：{0}", titleName);
        var d = null;
        try { d = new Packages.mindustry.ui.dialogs.BaseDialog(title); }
        catch (eD) { d = new Packages.arc.scene.ui.Dialog(title); }
        var teams = [];
        try {
            var bt = Team.baseTeams;
            if (bt != null) {
                for (var ti = 0; ti < bt.length; ti++) teams.push(bt[ti]);
            }
        } catch (eBT) { }
        if (teams.length === 0) teams = [Team.derelict, Team.sharded, Team.crux, Team.malis, Team.green, Team.blue];
        for (var i = 0; i < teams.length; i++) {
            (function (tm) {
                var tname = "";
                try { tname = String(tm.name); } catch (eN) { tname = String(tm.id); }
                var hex = "";
                try { hex = tm.color != null ? String(tm.color.toString()).substring(0, 6) : ""; } catch (eC) { hex = ""; }
                var label = (hex !== "" ? "[#" + hex + "]●[] " : "") + LIB.tr("gtb.team." + tname, tname);
                var cell = d.cont.button(label, function () {
                    var live = findOnlinePlayer(id, uuid);
                    if (live == null) live = target;
                    if (switchPlayerTeam(live, tm)) {
                        try { d.hide(); } catch (eH) { }
                        uiApi.rebuild();
                    }
                });
                try { cell.width(156); cell.height(46); cell.pad(4); } catch (eS) { }
                if (i % 3 === 2) d.cont.row();
            })(teams[i]);
        }
        d.buttons.button(LIB.tr("gtb.btn.close", "关闭"), function () { d.hide(); }).width(120);
        try { d.closeOnBack(); } catch (eEsc) { }
        d.show();
        return true;
    } catch (e) {
        logErr("openTeamPickerDialog: " + e);
        return false;
    }
}

function localTeamOf() {
    try {
        return Vars.player == null ? null : Vars.player.team();
    } catch (e) {
        return null;
    }
}

function isSameTeamAsLocal(p) {
    if (p == null) return false;
    try {
        var lp = Vars.player;
        if (lp == null || p === lp) return false;
        var lt = teamIdOf(lp.team());
        var pt = teamIdOf(p.team());
        return lt >= 0 && pt >= 0 && lt === pt;
    } catch (e) {
        return false;
    }
}

function tileCoords(tile, p) {
    if (tile != null) {
        try { return { x: LIB.toInt(tile.x, 0), y: LIB.toInt(tile.y, 0) }; } catch (e1) { }
    }
    if (p != null) {
        try {
            var px = Math.floor(Number(p.x) / 8);
            var py = Math.floor(Number(p.y) / 8);
            return { x: px, y: py };
        } catch (e2) { }
    }
    return { x: 0, y: 0 };
}

var GTB_CLIENT_SKIP = {};
var GTB_REACTOR_SKIP = {};
var GTB_PEER_DETECT = {};
var GTB_CLIENT_TARGETS = {};
var GTB_ACTIVE_VOTE = { target: "", at: 0, voted: false, byGtb: false };
var GTB_CHAT_SCAN = { field: null, ready: false, lastHead: "" };

function clientSkipLog(ruleCode, why, p) {
    var now = nowMs();
    var pname = p == null ? "-" : nameOf(p);
    var sk = String(ruleCode) + "|" + String(why) + "|" + pname;
    var prev = GTB_CLIENT_SKIP[sk] || 0;
    if (now - prev < 10000) return;
    GTB_CLIENT_SKIP[sk] = now;
    dbg("client skip " + ruleCode + " reason=" + why + " target=" + pname);
}

function findPlayerByPlainName(plainName) {
    var clean = LIB.safeName(plainName);
    if (clean === "" || clean === "?") return null;
    var found = null;
    eachPlayer(function (p) {
        if (found == null && nameOf(p) === clean) found = p;
    });
    return found;
}

function tryQueueAutoVoteYes(now) {
    if (!isClientGuard()) return false;
    if (cfg().clientAutoVoteYes !== true) return false;
    if (GTB_ACTIVE_VOTE.target === "" || now - GTB_ACTIVE_VOTE.at >= 30000 || GTB_ACTIVE_VOTE.voted === true) return false;
    var vt = findPlayerByPlainName(GTB_ACTIVE_VOTE.target);
    if (vt == null || vt === Vars.player || isTrusted(vt) || !isSameTeamAsLocal(vt)) return false;
    var matchedTarget = (now - (GTB_CLIENT_TARGETS[GTB_ACTIVE_VOTE.target] || 0)) < 35000;
    if (GTB_ACTIVE_VOTE.byGtb !== true && !matchedTarget) return false;
    GTB_ACTIVE_VOTE.voted = true;
    GTB_CHAT_QUEUE.push({ at: now + 300, kind: "chat", text: "/vote y", isVoteYes: true });
    dbg("client auto /vote y target=" + GTB_ACTIVE_VOTE.target);
    return true;
}

function cancelQueuedForPeer(chunk) {
    if (GTB_CHAT_QUEUE.length === 0) return;
    var kept = [];
    for (var i = 0; i < GTB_CHAT_QUEUE.length; i++) {
        var it = GTB_CHAT_QUEUE[i];
        if (it == null) continue;
        if (it.kind === "chat" && it.isVoteYes !== true && (chunk === "" || it.chunk === chunk || it.isDetect === true)) {
            continue;
        }
        kept.push(it);
    }
    GTB_CHAT_QUEUE = kept;
}

function onPeerChat(p, msg) {
    if (!isClientGuard() || p == null) return;
    try {
        if (Vars.player != null && p === Vars.player) return;
    } catch (eSelf) { }
    if (!isSameTeamAsLocal(p)) return;
    var d = LIB.parseDetectCoords(msg);
    if (d != null) {
        var now = nowMs();
        GTB_PEER_DETECT["any"] = now;
        if (d.chunk !== "") GTB_PEER_DETECT["chunk:" + d.chunk] = now;
        cancelQueuedForPeer(d.chunk);
        dbg("peer detect seen from=" + nameOf(p) + " chunk=" + d.chunk);
    }
}

function scanVoteChat(now) {
    if (Vars.ui == null || Vars.ui.chatfrag == null) return;
    var cf = Vars.ui.chatfrag;
    if (!GTB_CHAT_SCAN.ready) {
        GTB_CHAT_SCAN.ready = true;
        try {
            GTB_CHAT_SCAN.field = fieldByObject(cf, "messages");
            if (GTB_CHAT_SCAN.field != null) GTB_CHAT_SCAN.field.setAccessible(true);
        } catch (eF) { GTB_CHAT_SCAN.field = null; }
    }
    if (GTB_CHAT_SCAN.field == null) return;
    var seq = null;
    try { seq = GTB_CHAT_SCAN.field.get(cf); } catch (eG) { return; }
    if (seq == null) return;
    var n = seqSize(seq);
    if (n <= 0) return;
    var head = "";
    try { head = String(seq.get(0)); } catch (eH) { return; }
    if (head === GTB_CHAT_SCAN.lastHead) {
        tryQueueAutoVoteYes(now);
        return;
    }
    var fresh = [];
    var lim = Math.min(n, 6);
    for (var i = 0; i < lim; i++) {
        var line = "";
        try { line = String(seq.get(i)); } catch (eL) { continue; }
        if (line === GTB_CHAT_SCAN.lastHead) break;
        fresh.push(line);
    }
    GTB_CHAT_SCAN.lastHead = head;
    for (var k = fresh.length - 1; k >= 0; k--) {
        var info = LIB.parseVoteChatLine(fresh[k]);
        if (info == null) continue;
        if (info.kind === "ended") {
            GTB_ACTIVE_VOTE.target = "";
            GTB_ACTIVE_VOTE.at = 0;
            GTB_ACTIVE_VOTE.voted = false;
            GTB_ACTIVE_VOTE.byGtb = false;
        } else if (info.kind === "active") {
            if (info.target !== GTB_ACTIVE_VOTE.target || now - GTB_ACTIVE_VOTE.at >= 30000) {
                GTB_ACTIVE_VOTE.voted = false;
                GTB_ACTIVE_VOTE.byGtb = false;
            }
            GTB_ACTIVE_VOTE.target = info.target;
            GTB_ACTIVE_VOTE.at = now;
        } else if (info.kind === "gtbVote") {
            GTB_ACTIVE_VOTE.byGtb = true;
            GTB_ACTIVE_VOTE.at = now;
        }
    }
    tryQueueAutoVoteYes(now);
}

function clientTrigger(p, ruleCode, reasonStr, tile) {
    if (!isClientGuard()) return false;
    var cfg0 = cfg();
    var isSelf = false;
    try {
        if (p != null) {
            isSelf = (Vars.player != null && p === Vars.player);
            if (isSelf) {
                if (cfg0.exemptSelf !== false) {
                    clientSkipLog(ruleCode, "self", p);
                    return false;
                }
            } else {
                if (isTrusted(p)) {
                    clientSkipLog(ruleCode, "trusted", p);
                    return false;
                }
                if (!isSameTeamAsLocal(p)) {
                    clientSkipLog(ruleCode, "diffTeam", p);
                    return false;
                }
            }
        }
    } catch (e0) { return false; }

    var now = nowMs();
    var xy = tileCoords(tile, p);
    var chunk = LIB.chunkKey(xy.x, xy.y, 10);
    var cdKey = p != null ? playerKey(p) : ("chunk:" + chunk);
    if (cdKey === "") return false;
    var prev = GTB_CLIENT_CD[cdKey] || 0;
    if (now - prev < cfg0.clientCooldown * 1000) {
        clientSkipLog(ruleCode, "cooldown", p);
        return false;
    }
    if (p != null) GTB_CLIENT_TARGETS[nameOf(p)] = now;

    var cmds = cfg0.clientCmds || [];
    var canAdminSwitch = (cfg0.clientAdminSwitch === true && p != null && isLocalClientAdmin() && canSwitchTeam(p));
    var pid = p != null ? playerIdOf(p) : -1;
    var switched = false;

    try {
        var peerChunkAt = GTB_PEER_DETECT["chunk:" + chunk] || 0;
        var peerAnyAt = GTB_PEER_DETECT["any"] || 0;
        if ((peerChunkAt > 0 && now - peerChunkAt < cfg0.clientCooldown * 1000) || (peerAnyAt > 0 && now - peerAnyAt < 3000)) {
            GTB_CLIENT_CD[cdKey] = now;
            clientSkipLog(ruleCode, "peerDedup", p);
            var didVoteYes = tryQueueAutoVoteYes(now);
            if (canAdminSwitch) {
                GTB_CHAT_QUEUE.push({ at: now + (didVoteYes ? 650 : 350), kind: "switchTeam", targetId: pid, targetUuid: uuidOf(p), team: Team.derelict });
                switched = true;
            }
            return switched;
        }

        var rawName = "";
        try { rawName = p != null && p.name != null ? String(p.name) : ""; } catch (eN) { rawName = ""; }
        var ctx = {
            x: xy.x,
            y: xy.y,
            pos: "(" + xy.x + "," + xy.y + ")",
            player: p != null ? nameOf(p) : "?",
            rawPlayer: rawName,
            id: pid >= 0 ? String(pid) : "",
            uuid: p != null ? uuidOf(p) : "",
            reason: reasonStr == null ? "" : String(reasonStr),
            rule: ruleCode == null ? "" : String(ruleCode)
        };

        var voteActive = GTB_ACTIVE_VOTE.target !== "" && (now - GTB_ACTIVE_VOTE.at < 30000);
        var jitter = 200 + Math.floor(Math.random() * 450);
        var sent = 0;
        var hasSwitchCmd = false;
        for (var i = 0; i < cmds.length; i++) {
            var tpl = LIB.trimStr(cmds[i]);
            if (tpl === "") continue;
            if (p == null && (tpl.indexOf("{id}") >= 0 || tpl.indexOf("{player}") >= 0 || tpl.indexOf("{rawPlayer}") >= 0)) {
                continue;
            }
            var line = formatIcons(LIB.formatClientCmd(tpl, ctx));
            if (LIB.trimStr(line) === "") continue;
            var actCmd = LIB.parseAdminActionCmd(line);
            if (actCmd != null) {
                if (p != null && canSwitchTeam(p)) {
                    GTB_CHAT_QUEUE.push({ at: now + jitter + sent * 450, kind: "switchTeam", targetId: pid, targetUuid: uuidOf(p), team: actCmd.team });
                    sent++;
                    hasSwitchCmd = true;
                }
                continue;
            }
            var isVoteKickCmd = LIB.startsWith(LIB.lower(LIB.trimStr(line)), "/votekick");
            if (isVoteKickCmd) {
                if (isSelf) continue;
                if (voteActive) {
                    if (cfg0.clientAutoVoteYes === true && p != null && nameOf(p) === GTB_ACTIVE_VOTE.target) {
                        tryQueueAutoVoteYes(now);
                    }
                    continue;
                }
                GTB_ACTIVE_VOTE.voted = true;
            }
            GTB_CHAT_QUEUE.push({
                at: now + jitter + sent * 450,
                kind: "chat",
                text: line,
                chunk: chunk,
                isDetect: LIB.lower(line).indexOf("[gtbdetect]") >= 0
            });
            sent++;
        }
        if (canAdminSwitch && !hasSwitchCmd) {
            GTB_CHAT_QUEUE.push({ at: now + jitter + sent * 450 + 250, kind: "switchTeam", targetId: pid, targetUuid: uuidOf(p), team: Team.derelict });
            switched = true;
        }
        if (sent <= 0 && !switched) {
            clientSkipLog(ruleCode, "noCmd", p);
            return false;
        }
        GTB_CLIENT_CD[cdKey] = now;
        dbg("client trigger " + ruleCode + " target=" + cdKey + " lines=" + sent + " switchQueued=" + (switched ? 1 : 0));
        return true;
    } catch (eCT) {
        dbg("client trigger err: " + eCT);
        logErr("clientTrigger: " + eCT);
        return switched;
    }
}

function drainChatQueue(now) {
    if (GTB_CHAT_QUEUE.length === 0) return;
    if (GTB_CHAT_QUEUE[0].at > now) return;
    var item = GTB_CHAT_QUEUE.shift();
    if (item == null) return;
    if (item.kind === "switchTeam") {
        var tp = findOnlinePlayer(item.targetId, item.targetUuid);
        if (tp != null) switchPlayerTeam(tp, item.team);
        return;
    }
    if (LIB.trimStr(item.text) === "") return;
    try {
        Call.sendChatMessage(item.text);
        dbg("client chat sent: " + item.text);
    } catch (e) {
        dbg("client chat err: " + e);
        logErr("client chat: " + e);
    }
}

var GTB_TP_BREAK = { queue: [], queued: {}, active: null, orig: null };

function resetClientTeleportBreak() {
    GTB_TP_BREAK = { queue: [], queued: {}, active: null, orig: null };
}

function addBreakPlanToUnit(u, tile) {
    if (u == null || tile == null) return false;
    try {
        var bp = new Packages.mindustry.entities.units.BuildPlan(tile.x, tile.y);
        u.addBuild(bp, false);
        return true;
    } catch (e) {
        try {
            Vars.control.input.breakBlock(tile.x, tile.y);
            return true;
        } catch (e2) {
            return false;
        }
    }
}

function teleportUnitTo(u, x, y) {
    if (u == null) return false;
    try {
        u.set(x, y);
        if (u.vel != null) u.vel.set(0, 0);
        return true;
    } catch (e) {
        return false;
    }
}

function queueClientTeleportBreak(b, p, ruleCode) {
    if (!isClientGuard()) return false;
    var cfg0 = cfg();
    if (cfg0.clientTeleportBreak !== true) return false;
    if (b == null || b.tile == null) return false;
    if (p != null) {
        var isSelf = false;
        try { isSelf = (Vars.player != null && p === Vars.player); } catch (eS) { isSelf = false; }
        if (isSelf) {
            if (cfg0.exemptSelf !== false) return false;
        } else if (isTrusted(p)) {
            return false;
        }
    }
    var lt = localTeamOf();
    try { if (lt == null || b.team !== lt) return false; } catch (eT) { return false; }
    var lp = null, u = null;
    try { lp = Vars.player; u = lp == null ? null : lp.unit(); } catch (eU) { u = null; }
    if (lp == null || u == null || u.dead === true) return false;
    try { if (lp.isBuilder() !== true) return false; } catch (eB) { return false; }
    var key = tileKey(b.tile);
    if (key === "" || GTB_TP_BREAK.queued[key] === true) return false;
    GTB_TP_BREAK.queued[key] = true;
    GTB_TP_BREAK.queue.push({
        key: key,
        tile: b.tile,
        build: b,
        x: Number(b.x),
        y: Number(b.y),
        rule: ruleCode == null ? "" : String(ruleCode),
        startedAt: 0
    });
    return true;
}

function stepClientTeleportBreak(now) {
    if (!isClientGuard() || cfg().clientTeleportBreak !== true) {
        if (GTB_TP_BREAK.active != null || GTB_TP_BREAK.queue.length > 0) resetClientTeleportBreak();
        return;
    }
    var lp = null, u = null, lt = localTeamOf();
    try { lp = Vars.player; u = lp == null ? null : lp.unit(); } catch (eU) { u = null; }
    var canBuild = (lp != null && u != null && u.dead !== true && lt != null);
    if (canBuild) {
        try { canBuild = (lp.isBuilder() === true); } catch (eB) { canBuild = false; }
    }
    if (!canBuild) {
        if (GTB_TP_BREAK.active != null || GTB_TP_BREAK.queue.length > 0) resetClientTeleportBreak();
        return;
    }
    if (GTB_TP_BREAK.active != null) {
        var act = GTB_TP_BREAK.active;
        var stillSameTeam = false;
        try { stillSameTeam = (act.build != null && act.build.team === lt); } catch (eT) { stillSameTeam = false; }
        if (!watchLive(act.build) || !stillSameTeam || now - act.startedAt > 6000) {
            delete GTB_TP_BREAK.queued[act.key];
            GTB_TP_BREAK.active = null;
            dbg("client tpBreak end " + act.rule + " at " + act.key + " live=" + (watchLive(act.build) ? 1 : 0));
        } else {
            teleportUnitTo(u, act.x, act.y);
            try { if (u.plans != null && u.plans.size === 0) addBreakPlanToUnit(u, act.tile); } catch (eP) { }
            return;
        }
    }
    while (GTB_TP_BREAK.active == null && GTB_TP_BREAK.queue.length > 0) {
        var next = GTB_TP_BREAK.queue.shift();
        if (next == null) continue;
        var nextTeamOk = false;
        try { nextTeamOk = (next.build != null && next.build.team === lt); } catch (eT2) { nextTeamOk = false; }
        if (!watchLive(next.build) || !nextTeamOk) {
            delete GTB_TP_BREAK.queued[next.key];
            continue;
        }
        if (GTB_TP_BREAK.orig == null) GTB_TP_BREAK.orig = { x: Number(u.x), y: Number(u.y) };
        next.startedAt = now;
        GTB_TP_BREAK.active = next;
        teleportUnitTo(u, next.x, next.y);
        addBreakPlanToUnit(u, next.tile);
        dbg("client tpBreak start " + next.rule + " at " + next.key);
        return;
    }
    if (GTB_TP_BREAK.active == null && GTB_TP_BREAK.queue.length === 0 && GTB_TP_BREAK.orig != null) {
        teleportUnitTo(u, GTB_TP_BREAK.orig.x, GTB_TP_BREAK.orig.y);
        GTB_TP_BREAK.orig = null;
        dbg("client tpBreak return");
    }
}

var GTB_HUMAN_TEAMS = {};
var GTB_HUMAN_TEAMS_READY = false;

function teamIdOf(team) {
    if (team == null) return -1;
    try {
        if (String(team.name) === "derelict") return -1;
        return Number(team.id);
    } catch (e) {
        return -1;
    }
}

function refreshHumanTeams() {
    GTB_HUMAN_TEAMS = {};
    eachPlayer(function (p) {
        var t = null;
        try { t = p.team(); } catch (e) { t = null; }
        var tid = teamIdOf(t);
        if (tid >= 0) GTB_HUMAN_TEAMS[tid] = true;
    });
    GTB_HUMAN_TEAMS_READY = true;
}

function isHumanTeam(team) {
    var tid = teamIdOf(team);
    if (tid < 0) return false;
    if (GTB_HUMAN_TEAMS_READY) return GTB_HUMAN_TEAMS[tid] === true;
    var found = false;
    eachPlayer(function (p) {
        if (found) return;
        try {
            if (teamIdOf(p.team()) === tid) found = true;
        } catch (e) { }
    });
    return found;
}

function isWatched(uuid) {
    return GTB.watched[LIB.trimStr(uuid)] === true;
}

function isBanned(uuid) {
    var u = LIB.trimStr(uuid);
    if (GTB.banned[u] === true) return true;
    return GTB.vanBan != null && GTB.vanBan[u] === true;
}

function targetOf(p) {
    if (!isAuthority() && isClientGuard()) {
        return isTrusted(p) ? "skip" : "target";
    }
    return LIB.targetKind(cfg(), isTrusted(p), isWatched(uuidOf(p)));
}

function tileKey(tile) {
    try { return tile.x + "," + tile.y; } catch (e) { return ""; }
}

function blockNameOf(b) {
    try { return String(b.block.name); } catch (e) { return ""; }
}

// ---------------------------------------------------------------- 队伍 / 旁观

// 记录原队伍后把玩家转成旁观（队伍 0）
function toDerelict(p, reason, quiet) {
    if (p == null) return false;
    var uuid = uuidOf(p);
    try {
        if (GTB.origTeam[uuid] == null) {
            var t = p.team();
            if (t != null && String(t.name) !== "derelict") GTB.origTeam[uuid] = t;
        }
    } catch (e) { }
    try {
        var u = p.unit();
        if (u != null) p.clearUnit();
    } catch (e2) { }
    var ok = false;
    try { p.team(Team.derelict); ok = true; } catch (e3) { logErr("转旁观失败：" + e3); }
    if (ok && quiet !== true) {
        try { p.sendMessage(LIB.textSpectate(nameOf(p), reason)); } catch (e4) { }
    }
    return ok;
}

function restoreTeam(p) {
    if (p == null) return false;
    var uuid = uuidOf(p);
    var t = GTB.origTeam[uuid];
    if (t == null) return false;
    delete GTB.origTeam[uuid];
    try { p.team(t); return true; } catch (e) { logErr("恢复队伍失败：" + e); return false; }
}

// ---------------------------------------------------------------- 名单

function addBlacklist(uuid, name, reason, silent) {
    var cfg0 = cfg();
    var list = LIB.addEntry(cfg0.blacklist, { uuid: uuid, name: name, reason: reason, at: nowMs() });
    cfg0.blacklist = list;
    GTB.banned[LIB.trimStr(uuid)] = true;
    swrite(LIB.KEYS.blacklist, LIB.dumpJsonArray(list));
    if (cfg0.vanillaBan) banVanilla(uuid);
    if (silent !== true) broadcast(LIB.textBan(name, reason));
    return true;
}

function removeBlacklist(uuid, why) {
    var cfg0 = cfg();
    var list = LIB.removeEntry(cfg0.blacklist, uuid);
    cfg0.blacklist = list;
    delete GTB.banned[LIB.trimStr(uuid)];
    swrite(LIB.KEYS.blacklist, LIB.dumpJsonArray(list));
    if (cfg0.vanillaBan) unbanVanilla(uuid);
    var p = playerByUuid(uuid);
    var back = p != null ? restoreTeam(p) : false;
    var label = p != null ? nameOf(p) : LIB.safeName(uuid);
    var w = why == null ? LIB.tr("gtb.msg.reasonManual", "手动") : String(why);
    if (back) {
        broadcast(LIB.textInfo(LIB.tr("gtb.msg.unbanWithTeam", "已移出黑名单（{0}）：{1}，已恢复队伍", w, label)));
    } else {
        broadcast(LIB.textInfo(LIB.tr("gtb.msg.unban", "已移出黑名单（{0}）：{1}", w, label)));
    }
    return true;
}

function addWatch(uuid, name) {
    var cfg0 = cfg();
    if (LIB.findIndex(cfg0.watch, uuid) >= 0) return false;
    cfg0.watch = LIB.addEntry(cfg0.watch, { uuid: uuid, name: name, at: nowMs() });
    GTB.watched[LIB.trimStr(uuid)] = true;
    swrite(LIB.KEYS.watch, LIB.dumpJsonArray(cfg0.watch));
    dbg("watch added " + LIB.safeName(name) + " (" + LIB.shortId(uuid) + ")");
    return true;
}

function removeWatch(uuid) {
    var cfg0 = cfg();
    cfg0.watch = LIB.removeEntry(cfg0.watch, uuid);
    delete GTB.watched[LIB.trimStr(uuid)];
    swrite(LIB.KEYS.watch, LIB.dumpJsonArray(cfg0.watch));
    dbg("watch removed " + LIB.shortId(uuid));
    return true;
}

function banVanilla(uuid) {
    try {
        if (Vars.netServer == null || Vars.netServer.admins == null) return false;
        return Vars.netServer.admins.banPlayerID(String(uuid)) === true;
    } catch (e) {
        logErr("写入游戏封禁失败：" + e);
        return false;
    }
}

function unbanVanilla(uuid) {
    try {
        if (Vars.netServer == null || Vars.netServer.admins == null) return false;
        return Vars.netServer.admins.unbanPlayerID(String(uuid)) === true;
    } catch (e) {
        return false;
    }
}

// 惩罚：拉黑 + 立刻转旁观
function punish(p, reason) {
    if (p == null) return;
    var uuid = uuidOf(p);
    var name = nameOf(p);
    var msgReason = reason === LIB.REASON.firstBreak ? LIB.reasonText("firstBreak") : reason;
    addBlacklist(uuid, name, msgReason, true);
    broadcast(LIB.textBan(name, msgReason));
    toDerelict(p, msgReason, true);
}

// ---------------------------------------------------------------- 行为：交互计数

function noteInteract(p, kind) {
    // 控单位 / 指挥 / 配置都算「做过别的事」，之后不再按「进服第一个动作」判
    firstClear(p);
    var cfg0 = cfg();
    if (!cfg0.enable || !cfg0.bh.interact) return;
    if (p == null) return;
    if (isTrusted(p)) return;
    if (targetOf(p) !== "target") return;
    var uuid = playerKey(p);
    var now = nowMs();
    var n = GTB.win.hit(uuid, now);
    var action = LIB.interactAction(n, cfg0.thInteractCount, cfg0.thInteractWarn);
    if (action === "ban") {
        GTB.win.clear(uuid);
        delete GTB.interactWarned[uuid];
        var detail = kind == null
            ? LIB.tr("gtb.msg.interactDetail", "{0} 秒内 {1} 次", cfg0.thInteractWindow, n)
            : LIB.tr("gtb.msg.interactDetailKind", "{0} 秒内 {1} 次（{2}）", cfg0.thInteractWindow, n, kind);
        var fullReason = LIB.reasonText("interact") + "：" + detail;
        if (!isAuthority()) {
            clientTrigger(p, "interact", fullReason, null);
            return;
        }
        punish(p, fullReason);
    } else if (action === "warn") {
        if (!isAuthority()) return;
        var prevW = GTB.interactWarned[uuid] || 0;
        if (now - prevW >= cfg0.thInteractWindow * 1000) {
            GTB.interactWarned[uuid] = now;
            var wmsg = LIB.tr("gtb.msg.interactWarn", "交互过快（{0} 秒内 {1}/{2} 次）", cfg0.thInteractWindow, n, cfg0.thInteractCount);
            broadcast(LIB.textWarn(nameOf(p), wmsg));
        }
    }
}

// ---------------------------------------------------------------- 行为：病毒逻辑

function isLogicBuild(b) {
    if (b == null) return false;
    if (LOGIC_BUILD_CLS != null) {
        try { if (b instanceof LOGIC_BUILD_CLS) return true; } catch (e) { }
    } else {
        try { if (b instanceof Packages.mindustry.world.blocks.logic.LogicBlock.LogicBuild) return true; } catch (e2) { }
    }
    return isLogicBlock(b);
}

// 判据同检查器 rules/virus-logic.json：剥离行内 # 注释并折叠空格/Tab 后，
// 指令为 ucontrol build … 且包含独立参数 @this（纯字符扫描，不用正则字面量）。
function isVirusCode(code) {
    if (code == null) return false;
    var s = String(code);
    if (s === "") return false;
    if (s.indexOf("@this") < 0 || s.indexOf("ucontrol") < 0) return false;
    var lines = s.split("\n");
    for (var i = 0; i < lines.length; i++) {
        var raw = lines[i];
        var hash = raw.indexOf("#");
        if (hash >= 0) raw = raw.substring(0, hash);
        var tokens = [];
        var cur = "";
        for (var j = 0; j < raw.length; j++) {
            var ch = raw.charAt(j);
            if (ch === " " || ch === "\t" || ch === "\r") {
                if (cur !== "") { tokens.push(cur); cur = ""; }
            } else {
                cur += ch;
            }
        }
        if (cur !== "") tokens.push(cur);
        if (tokens.length < 3) continue;
        if (tokens[0] !== "ucontrol" || tokens[1] !== "build") continue;
        for (var k = 2; k < tokens.length; k++) {
            if (tokens[k] === "@this") return true;
        }
    }
    return false;
}

function disableLogic(b) {
    try {
        var asm = Packages.mindustry.logic.LAssembler.assemble("", false);
        b.executor.load(asm);
        // 代码也清掉：否则保存/重载、或别人再点一下配置，会按原代码重新编译回去。
        try { b.code = ""; } catch (e0) { }
        return true;
    } catch (e) {
        logErr("禁用逻辑失败：" + e);
        dbg("disableLogic failed " + e);
        return false;
    }
}

function checkVirus(b, p) {
    var cfg0 = cfg();
    if (!cfg0.enable || !cfg0.bh.virus) return false;
    if (b == null) return false;
    var bt = null;
    try { bt = b.team; } catch (eTeam) { bt = null; }
    if (!isHumanTeam(bt)) return false;
    var key = "";
    try { key = b.tile.x + "," + b.tile.y; } catch (e2) { key = ""; }
    if (p != null && isTrusted(p)) return false;
    if (p == null && key !== "" && isTrustedOwner(GTB.builders[key])) return false;
    var code = "";
    try { code = b.code == null ? "" : String(b.code); } catch (e) { return false; }
    if (!isVirusCode(code)) return false;
    if (key !== "") GTB_VIRUS[key] = true;
    if (!isAuthority()) {
        var ownerP = p != null ? p : playerByOwner(GTB.builders[key]);
        if (ownerP == null) ownerP = playerByLastAccessed(b);
        clientTrigger(ownerP, "virus", LIB.reasonText("virus"), b.tile);
        return true;
    }
    disableLogic(b);
    dbg("virus disabled " + key + " by=" + (p == null ? "-" : nameOf(p)));
    broadcast(LIB.textInfo(LIB.tr("gtb.msg.virusDisabled", "已停用 ({0}) 病毒逻辑。", key === "" ? "?" : key)));
    if (p == null || targetOf(p) !== "target") return true;
    punish(p, LIB.reasonText("virus"));
    return true;
}

// ---------------------------------------------------------------- 行为：钍堆

function nearestCoreTiles(b) {
    try {
        var team = b.team;
        if (team == null) return -1;
        var cores = team.data().cores;
        var n = seqSize(cores);
        var best = -1;
        for (var i = 0; i < n; i++) {
            var c = seqGet(cores, i);
            if (c == null) continue;
            var dx = (c.x - b.x) / 8.0;
            var dy = (c.y - b.y) / 8.0;
            var d = Math.sqrt(dx * dx + dy * dy);
            if (best < 0 || d < best) best = d;
        }
        return best;
    } catch (e) {
        return -1;
    }
}

function checkReactorNear(b, p) {
    var cfg0 = cfg();
    if (!cfg0.enable || !cfg0.bh.reactorNear) return;
    if (b == null) return;
    var bt = null;
    try { bt = b.team; } catch (eTeam) { bt = null; }
    if (!isHumanTeam(bt)) return;
    if (p == null || isTrusted(p) || targetOf(p) !== "target") return;
    var d = nearestCoreTiles(b);
    if (d < 0) return;
    if (d > cfg0.thReactorNear) return;
    var dist = Math.round(d * 10) / 10;
    var msg = LIB.tr("gtb.msg.reactorNearDetail", "{0}（{1} 格 < {2} 格）", LIB.reasonText("reactorNear"), dist, cfg0.thReactorNear);
    if (!isAuthority()) {
        queueClientTeleportBreak(b, p, "reactorNear");
        clientTrigger(p, "reactorNear", msg, b.tile);
        return;
    }
    var rxy = tileCoords(b.tile, p);
    broadcastThrottled("reactorNear|" + playerKey(p) + "|" + LIB.chunkKey(rxy.x, rxy.y, 10), LIB.textWarn(nameOf(p), msg), 15000);
}

// ---------------------------------------------------------------- 反射
//
// Rhino 里 "Packages.xxx.SomeClass" 是 NativeJavaClass，只暴露 **static** 成员：
// getDeclaredField / getField / getSuperclass / getName 这些 java.lang.Class 的实例方法
// 在它上面一律不可达（实测会抛 InternalError，或静默返回 null）。
// 但 "Packages.java.lang.Class.forName(name)" 返回的是**真 Class**，实例方法全可用。
// 所以按类名取字段要走 findFieldByName，不能直接拿类引用当 Class 用。
function findField(cls, name) {
    var c = cls;
    var guard = 0;
    while (c != null && guard < 64) {
        guard++;
        try { return c.getDeclaredField(name); } catch (e) { }
        try { c = c.getSuperclass(); } catch (e2) { return null; }
    }
    return null;
}

function findFieldByName(className, name) {
    try { return Packages.java.lang.Class.forName(className).getDeclaredField(name); } catch (e) { return null; }
}

function fieldByObject(obj, name) {
    // 真实例上 getClass() 返回可用 Class，所以先按动态类型找，再按类名兜底。
    var f = null;
    try { f = findField(obj.getClass(), name); } catch (e) { f = null; }
    if (f != null) return f;
    try { return findFieldByName(String(obj.getClass().getName()), name); } catch (e2) { return null; }
}

// ---------------------------------------------------------------- enabled 字段

// v146+ 的发布 jar 里没有 entities/comp 包：ECS 字段是"生成物"，
// mindustry/gen/Building.class 上声明 public boolean enabled（实测 flags 0x81）。
// public 字段在 Rhino 里可以直接读写，反射只是兜底。
function setEnabled(b, v) {
    if (b == null) return false;
    try { b.enabled = v === true; return b.enabled === (v === true); } catch (e) { }
    try {
        var f = fieldByObject(b, "enabled");
        if (f == null) return false;
        f.setAccessible(true);
        f.setBoolean(b, v === true);
        return true;
    } catch (e2) {
        return false;
    }
}

function getEnabled(b) {
    if (b == null) return true;
    try { return b.enabled === true; } catch (e) { }
    try {
        var f = fieldByObject(b, "enabled");
        if (f == null) return true;
        f.setAccessible(true);
        return f.getBoolean(b) === true;
    } catch (e2) {
        return true;
    }
}

// 读数字字段：先直接读（public 字段），失败走反射。
// 注意 heat 是 0..1 的**比例**（NuclearReactor 里 heat >= 0.999 就 kill()），不是绝对值。
function readNum(obj, name, dflt) {
    if (obj == null) return dflt;
    try {
        var v = obj[name];
        if (v != null) {
            var n = Number(v);
            if (!isNaN(n)) return n;
        }
    } catch (e) { }
    try {
        var f = fieldByObject(obj, name);
        if (f != null) {
            f.setAccessible(true);
            var m = Number(f.getFloat(obj));
            if (!isNaN(m)) return m;
        }
    } catch (e2) { }
    return dflt;
}

// 逻辑建筑判据：按方块类型判（issubclass），比 instanceof 嵌套 build 类更稳。
function isLogicBlock(b) {
    if (b == null) return false;
    try {
        if (LOGIC_BLOCK_CLS != null) return b.block instanceof LOGIC_BLOCK_CLS;
        return b.block instanceof Packages.mindustry.world.blocks.logic.LogicBlock;
    } catch (e) { return false; }
}

// ---------------------------------------------------------------- 扫描：钍堆热量 / 爆混发电机

var GTB_REACTORS = {};
var GTB_GENS = {};
// 进服后的第一个动作：如果第一件事就是拆建筑，直接拉黑 + 通告，并把建筑按原样放回去。
// 只跟踪「刚进服、还没做过任何别的事」的人；建方块 / 改配置 / 控单位 / 指挥都算做过别的事。
var GTB_FIRST = {};
// 正在被拆、但还没拆完的建筑：键是 tileKey，值是 { snap, name }。
// 拆除一开始（Build.beginBreak）tile 就被换成 ConstructBlock、原方块存进 previous，
// 等到 deconstructFinish 时 tile.block() 已经是 build1/2/3 —— 拿它还原会得到一个
// previous=air 的构造块，看上去就是"放回去的是空的"。所以快照必须在拆的一开始做。
var GTB_BREAK = {};

function firstMark(p) {
    var uuid = playerKey(p);
    if (uuid === "") return;
    GTB_FIRST[uuid] = { t: nowMs(), done: false };
}

function firstClear(p) {
    if (p == null) return;
    var rec = GTB_FIRST[playerKey(p)];
    if (rec != null) rec.done = true;
}

function firstPending(p) {
    if (p == null) return false;
    var rec = GTB_FIRST[playerKey(p)];
    return rec != null && rec.done !== true;
}

// 时间窗与「多次交互」共用同一个秒数（cfg.thInteractWindow，默认 10 秒）：
// 进服后才动手的快速骚扰号才判，进服很久以后拆一块自己的东西不该被算成第一件事。
function firstRecent(p, winSec) {
    if (p == null) return false;
    var rec = GTB_FIRST[playerKey(p)];
    if (rec == null || rec.done === true) return false;
    var win = LIB.toInt(winSec, 0) * 1000;
    if (win <= 0) return true;
    return (nowMs() - LIB.toInt(rec.t, 0)) <= win;
}

function localNotice(msg) {
    try {
        if (Vars.player != null) Vars.player.sendMessage(msg);
    } catch (e) { }
    dbg("localNotice: " + LIB.stripTags(msg));
}

function blockLabelOf(blockOrBuild) {
    if (blockOrBuild == null) return "";
    try {
        var blk = blockOrBuild.block != null ? blockOrBuild.block : blockOrBuild;
        if (blk == null) return "";
        if (blk.localizedName != null && String(blk.localizedName) !== "") return String(blk.localizedName);
        if (blk.name != null) return String(blk.name);
    } catch (e) { }
    return "";
}

function reportFirstAction(p, kindText, tile, blockOrBuild) {
    if (p == null || !firstPending(p)) return false;
    firstClear(p);
    if (isTrusted(p)) return false;
    if (cfg().firstActionNotice !== true) return false;
    var detail = kindText == null ? "" : String(kindText);
    var bLabel = blockLabelOf(blockOrBuild);
    if (bLabel !== "") detail += " " + bLabel;
    var tk = tile == null ? "" : tileKey(tile);
    if (tk !== "") detail += " (" + tk + ")";
    localNotice(LIB.textFirstAction(nameOf(p), detail));
    return true;
}

// 建筑里装的物品 / 液体：content 表的每一项都问一次，只留数量 > 0 的。
// 不用 ItemModule.each(LiquidModule.each)：那是 Java 单方法接口，无头环境里传 JS 函数不一定认。
function itemSnapshot(m) {
    var out = [];
    try {
        var seq = Packages.mindustry.Vars.content.items();
        if (seq == null) return out;
        var n = LIB.toInt(seq.size, 0);
        for (var i = 0; i < n; i++) {
            var it = seq.get(i);
            var q = LIB.toInt(m.get(it), 0);
            if (q > 0) out.push({ item: it, amount: q });
        }
    } catch (e) { }
    return out;
}

function liquidSnapshot(m) {
    var out = [];
    try {
        var seq = Packages.mindustry.Vars.content.liquids();
        if (seq == null) return out;
        var n = LIB.toInt(seq.size, 0);
        for (var i = 0; i < n; i++) {
            var lq = seq.get(i);
            var q = Number(m.get(lq));
            if (q > 0.0001) out.push({ liquid: lq, amount: q });
        }
    } catch (e) { }
    return out;
}

function restoreInventory(b, snap) {
    if (b == null || snap == null) return;
    try {
        if (b.items != null && snap.items != null) {
            try { b.items.clear(); } catch (e0) { }
            for (var i = 0; i < snap.items.length; i++) {
                try { b.items.set(snap.items[i].item, snap.items[i].amount); } catch (e1) { }
            }
        }
    } catch (e) { }
    try {
        if (b.liquids != null && snap.liquids != null) {
            try { b.liquids.clear(); } catch (e2) { }
            for (var j = 0; j < snap.liquids.length; j++) {
                try { b.liquids.set(snap.liquids[j].liquid, snap.liquids[j].amount); } catch (e3) { }
            }
        }
    } catch (e4) { }
}

function isConstructBlock(b) {
    if (b == null) return false;
    try { return b instanceof Packages.mindustry.world.blocks.ConstructBlock; } catch (e) { return false; }
}

// 拆除刚开始时的快照：这时候 tile.block() 已经变成 ConstructBlock，
// 原方块在 cb.previous、原建筑实例（还带着物品与液体）在 cb.prevBuild[0]。
function breakSnapshot(t, cb) {
    if (t == null || cb == null) return null;
    var snap = { block: null, team: null, rot: 0, conf: null, hp: 1, items: null, liquids: null };
    try { snap.block = cb.previous; } catch (e1) { snap.block = null; }
    try { if (snap.block === Packages.mindustry.content.Blocks.air) snap.block = null; } catch (e2) { }
    if (snap.block == null) return null;
    var old = null;
    try { if (cb.prevBuild != null && cb.prevBuild.size > 0) old = cb.prevBuild.get(0); } catch (e3) { old = null; }
    if (old != null) {
        try { snap.team = old.team; } catch (e4) { }
        try { snap.rot = old.rotation; } catch (e5) { }
        try { snap.conf = old.config(); } catch (e6) { }
        try { snap.hp = old.healthf(); } catch (e7) { }
        try { if (old.items != null) snap.items = itemSnapshot(old.items); } catch (e8) { }
        try { if (old.liquids != null) snap.liquids = liquidSnapshot(old.liquids); } catch (e9) { }
    } else {
        try { snap.rot = cb.rotation; } catch (e10) { }
    }
    if (snap.team == null) { try { snap.team = t.team(); } catch (e11) { } }
    return snap;
}

// 拆除事件发生在 tile.remove() 之前 ⇒ 这时候还能读到原方块的种类 / 队伍 / 朝向 / 配置 / 血量 / 库存
function tileSnapshot(t) {
    if (t == null) return null;
    var snap = { block: null, team: null, rot: 0, conf: null, hp: 1, items: null, liquids: null };
    try {
        snap.block = t.block();
        snap.team = t.team();
        var b = t.build;
        if (b != null) {
            try { snap.rot = b.rotation; } catch (e1) { }
            try { snap.conf = b.config(); } catch (e2) { }
            try { snap.hp = b.healthf(); } catch (e3) { }
            try { if (b.items != null) snap.items = itemSnapshot(b.items); } catch (e4) { }
            try { if (b.liquids != null) snap.liquids = liquidSnapshot(b.liquids); } catch (e5) { }
        }
    } catch (e) { return null; }
    return snap.block == null ? null : snap;
}

// 联机时服务端改图要走 setNet（Call.setTile），否则只有主机自己看得见；
// 有的版本 setNet 只发不收，落不下去就退回 setBlock。
function placeBlock(t, snap) {
    var on = false;
    try { on = Packages.mindustry.Vars.net != null && Packages.mindustry.Vars.net.active() === true; } catch (e1) { on = false; }
    if (on) {
        try { t.setNet(snap.block, snap.team, snap.rot); } catch (e2) { }
        try { if (t.block() === snap.block) return true; } catch (e3) { }
    }
    t.setBlock(snap.block, snap.team, snap.rot);
    return true;
}

// 放回原方块。allowConstruct=true 时允许覆盖正在拆的 ConstructBlock（拆除刚开始就原地撤销）；
// 否则只在原位已经空了（tile.remove() 之后是 air）时才动，避免盖掉别人刚铺的东西。
function restoreTile(t, snap, allowConstruct) {
    if (t == null || snap == null) return false;
    try {
        var air = Packages.mindustry.content.Blocks.air;
        var cur = t.block();
        if (cur !== air && !(allowConstruct === true && isConstructBlock(cur))) return false;
        placeBlock(t, snap);
        var nb = t.build;
        if (nb != null) {
            try { if (snap.hp < 1) nb.health = snap.block.health * snap.hp; } catch (e1) { }
            if (snap.conf != null) { try { nb.configured(null, snap.conf); } catch (e2) { } }
            restoreInventory(nb, snap);
        }
        return true;
    } catch (e) { logErr("restore: " + e); return false; }
}

// 拆除刚开始（Build.beginBreak 里 tile 已换成 ConstructBlock 之后触发）：这一瞬间就能判，
// 不用等方块真的被拆完；而且原地把 ConstructBlock 换回原方块就等于撤销了这次拆除。
function firstBreakBegin(e, p) {
    if (p == null || !firstPending(p)) return false;
    var cfg0 = cfg();
    if (!cfg0.enable || !cfg0.bh.firstBreak) { firstClear(p); return false; }
    if (isTrusted(p) || targetOf(p) !== "target") { firstClear(p); return false; }
    var t = null, cb = null, snap = null;
    try { t = e.tile; } catch (e1) { t = null; }
    try { cb = t == null ? null : t.build; } catch (e2) { cb = null; }
    if (!isConstructBlock(cb)) return false;
    try { snap = breakSnapshot(t, cb); } catch (e3) { snap = null; }
    if (snap == null) return false;
    reportFirstAction(p, LIB.tr("gtb.act.break", "拆除"), t, snap.block);
    if (!isAuthority()) {
        firstClear(p);
        clientTrigger(p, "firstBreak", LIB.reasonText("firstBreak"), t);
        return false;
    }
    var nm = nameOf(p);
    var key = tileKey(t);
    firstClear(p);
    punish(p, LIB.REASON.firstBreak);
    if (key !== "") GTB_BREAK[key] = { snap: snap, name: nm };
    var back = false;
    try { back = restoreTile(t, snap, true); } catch (e4) { back = false; }
    if (back) {
        if (key !== "") delete GTB_BREAK[key];
        broadcast(LIB.textInfo(LIB.tr("gtb.msg.restoredTile", "已还原 ({0}) 被拆建筑。", key)));
    }
    return back;
}

// 兜底：instantDeconstruct 的方块不触发 begin 事件（Build.beginBreak 里直接 deconstructFinish）；
// 以及 begin 时没能立刻放回的情况，在这里按拆除结束事件处理。
function firstBreakCheck(e, p) {
    if (p == null || !firstPending(p)) return;
    var cfg0 = cfg();
    if (!cfg0.enable || !cfg0.bh.firstBreak) { firstClear(p); return; }
    if (isTrusted(p) || targetOf(p) !== "target") { firstClear(p); return; }
    var t = null, cur = null, snap = null;
    try { t = e.tile; } catch (e1) { t = null; }
    try { cur = t == null ? null : t.block(); } catch (e0) { cur = null; }
    if (isConstructBlock(cur)) {
        // 拆除中途：原方块在 GTB_BREAK 里（onBuildEnd 的 breaking 分支会用），这里不重复处置
        return;
    }
    try { snap = tileSnapshot(t); } catch (e2) { snap = null; }
    var key = tileKey(t);
    reportFirstAction(p, LIB.tr("gtb.act.break", "拆除"), t, snap != null ? snap.block : cur);
    if (!isAuthority()) {
        firstClear(p);
        clientTrigger(p, "firstBreak", LIB.reasonText("firstBreak"), t);
        return;
    }
    firstClear(p);
    punish(p, LIB.REASON.firstBreak);
    if (snap == null) return;
    // 拆除事件之后这一帧 tile 才被清空，下一帧再放回去
    Packages.arc.Core.app.post(function () {
        try {
            if (restoreTile(t, snap)) {
                broadcast(LIB.textInfo(LIB.tr("gtb.msg.restoredTile", "已还原 ({0}) 被拆建筑。", key)));
            }
        } catch (e3) { logErr("restore post: " + e3); }
    });
}

// 读建筑里的物品 / 液体：没有对应模块的建筑上 b.items / b.liquids 是 null
function itemCount(b, item) {
    if (b == null) return 0;
    try {
        if (b.items != null) return LIB.toInt(b.items.get(item), 0);
    } catch (e) { }
    return 0;
}

function liquidAmount(b, liquid) {
    if (b == null) return 0;
    try {
        if (b.liquids != null) return Number(b.liquids.get(liquid));
    } catch (e) { }
    return 0;
}

function hasCryo(b) {
    try { return liquidAmount(b, Packages.mindustry.content.Liquids.cryofluid) > 0.0001; } catch (e) { return false; }
}

// 钍堆什么时候可以重新启用：钍被取空，或者已经通上冷冻液（热量会自己降下来）。
// 不用「热量归零」当判据 —— 钍还在时热量会一直涨，归零就恢复等于让它在 0 和 100 之间来回跳。
function reactorSafe(b) {
    try { if (itemCount(b, Packages.mindustry.content.Items.thorium) <= 0) return true; } catch (e) { }
    return hasCryo(b);
}

function isBlastGenName(name) {
    return name === "steam-generator" || name === "combustion-generator" || name === "turbine-generator";
}

function genLabel(name) {
    if (name === "steam-generator") return LIB.tr("gtb.gen.steam", "蒸汽发电机");
    if (name === "turbine-generator") return LIB.tr("gtb.gen.turbine", "涡轮发电机");
    return LIB.tr("gtb.gen.combustion", "火力发电机");
}

// 处置建造者：在线就当场拉黑 + 转旁观，离线就写进黑名单。
// 爆混发电机 / 钍堆都要能追到人，否则「停用了但没人被拉黑」等于没处置。
function punishBuilder(owner, reason, extra) {
    var msg = extra == null ? "" : String(extra);
    // 一轮扫描里处置太多人 = 一次性几十次 autosave + 广播，主线程会被堵住；
    // 超出预算的先只停用，下一秒那轮再拉黑（对 grief 来说晚 1 秒没有区别）。
    if (GTB_PUNISH.n >= GTB_PUNISH.max) {
        dbg("punish budget full, defer " + (owner == null ? "-" : owner.name));
        if (msg !== "") broadcastThrottled("extra|" + String(reason) + "|" + (owner != null ? owner.uuid : "anon"), LIB.textInfo(msg), 15000);
        return;
    }
    GTB_PUNISH.n = GTB_PUNISH.n + 1;
    if (owner != null) {
        if (isTrustedOwner(owner)) {
            dbg("owner is trusted, skip punish: " + owner.name);
            return;
        }
        var op = playerByUuid(owner.uuid);
        if (op != null) {
            if (isTrusted(op)) {
                dbg("owner is trusted, skip punish: " + nameOf(op));
                return;
            }
            punish(op, reason);
            if (msg !== "") broadcastThrottled("extra|" + String(reason) + "|" + owner.uuid, LIB.textInfo(msg), 15000);
            return;
        }
        addBlacklist(owner.uuid, owner.name, reason, true);
        broadcast(LIB.textBan(owner.name, reason));
        if (msg !== "") broadcastThrottled("extra|" + String(reason) + "|" + owner.uuid, LIB.textInfo(msg), 15000);
        return;
    }
    if (msg !== "") broadcastThrottled("extra|" + String(reason) + "|anon", LIB.textInfo(msg), 15000);
}

// 单个钍堆：由 watchStep 在每轮观察里调用（只走观察表，不再扫全图）
function stepReactor(b, key) {
    if (b == null) return;
    var cfg0 = cfg();
    var rec = GTB_REACTORS[key];
    var bt = null;
    try { bt = b.team; } catch (eTeam) { bt = null; }
    if (!isHumanTeam(bt)) {
        if (rec != null) delete GTB_REACTORS[key];
        return;
    }
    // heat 是 0..1 的比例（NuclearReactor 里 heat >= 0.999 就 kill()），不是绝对值
    var heat = readNum(b, "heat", 0);
    if (heat > 0.0001) GTB.stat.hot = GTB.stat.hot + 1;
    var rOwner = GTB.builders[key];
    if (isTrustedOwner(rOwner)) {
        if (heat > 0.0001 && GTB_REACTOR_SKIP[key] !== true) {
            GTB_REACTOR_SKIP[key] = true;
            dbg("reactor skip trusted " + key + " owner=" + (rOwner == null ? "-" : rOwner.name) + " host=" + (rOwner && rOwner.host ? 1 : 0));
        }
        if (rec != null) delete GTB_REACTORS[key];
        return;
    }
    var on = getEnabled(b) === true;
    if (cfg0.bh.reactorBoom && heat > 0.0001) {
        if (!isAuthority()) {
            if (rec == null) {
                GTB_REACTORS[key] = { byUs: false };
                var rp = playerByOwner(rOwner);
                if (rp == null) rp = playerByLastAccessed(b);
                queueClientTeleportBreak(b, rp, "reactorBoom");
                clientTrigger(rp, "reactorBoom", LIB.reasonText("reactorBoom"), b.tile);
            }
            return;
        }
        if (rec == null) {
            var off = setEnabled(b, false);
            GTB_REACTORS[key] = { byUs: off === true };
            var pct = Math.round(heat * 1000) / 10;
            dbg("reactor off " + key + " heat=" + pct + "% setEnabled=" + off + " owner=" + (GTB.builders[key] == null ? "-" : GTB.builders[key].name));
            punishBuilder(GTB.builders[key], LIB.reasonText("reactorBoom"),
                LIB.tr("gtb.msg.reactorDisabled", "已停用 ({0}) 过热钍堆。", key));
        } else if (on) {
            // 玩家又把它打开了：再停一次，但不重复通告、不重复拉黑
            setEnabled(b, false);
            dbg("reactor re-off " + key);
        }
        return;
    }
    if (!isAuthority()) return;
    // 不再升温：只恢复「我们自己停的」，而且要先满足安全条件
    if (rec != null && rec.byUs === true && !on) {
        if (reactorSafe(b)) {
            setEnabled(b, true);
            delete GTB_REACTORS[key];
            dbg("reactor restored " + key + " heat=" + Math.round(heat * 1000) / 10 + "%");
        } else if (rec.waiting !== true) {
            rec.waiting = true;
            dbg("reactor held " + key + " (thorium left, no cryo)");
        }
    }
}

// 爆混发电机：不清空爆混，只停用。同一个方块只提示 / 拉黑一次，
// 玩家再打开就静默再停 —— 这样「禁用的爆混火电或涡轮」不会再刷屏。
function handleBlastGen(b, name, key) {
    if (b == null) return false;
    var bt = null;
    try { bt = b.team; } catch (eTeam) { bt = null; }
    if (!isHumanTeam(bt)) return false;
    if (isTrustedOwner(GTB.builders[key])) return false;
    var on = getEnabled(b) === true;
    var rec = GTB_GENS[key];
    if (!isAuthority()) {
        if (rec == null) {
            GTB_GENS[key] = { byUs: false };
            var gp = playerByOwner(GTB.builders[key]);
            if (gp == null) gp = playerByLastAccessed(b);
            queueClientTeleportBreak(b, gp, "blastGen");
            clientTrigger(gp, "blastGen", LIB.reasonText("blastGen"), b.tile);
        }
        return false;
    }
    if (rec != null) {
        if (on) setEnabled(b, false);
        return false;
    }
    var off = setEnabled(b, false);
    GTB_GENS[key] = { byUs: off === true };
    var lab = genLabel(name);
    dbg("gen off " + key + " " + name + " setEnabled=" + off + " owner=" + (GTB.builders[key] == null ? "-" : GTB.builders[key].name));
    punishBuilder(GTB.builders[key], LIB.reasonText("blastGen"),
        LIB.tr("gtb.msg.genDisabled", "已停用 ({0}) {1}。", key, lab));
    return true;
}

// 单个爆混发电机：同样由 watchStep 调用
function stepGen(b, name, key) {
    if (b == null) return;
    var rec = GTB_GENS[key];
    var bt = null;
    try { bt = b.team; } catch (eTeam) { bt = null; }
    if (!isHumanTeam(bt) || isTrustedOwner(GTB.builders[key])) {
        if (rec != null) delete GTB_GENS[key];
        return;
    }
    var count = itemCount(b, Items.blastCompound);
    if (count <= 0) {
        // 爆混被取走了：忘掉它，玩家想开就开
        if (rec != null) delete GTB_GENS[key];
        return;
    }
    handleBlastGen(b, name, key);
}

// ---------------------------------------------------------------- 行为：矿渣通入石油储罐（四种储液罐反点火）

var GTB_WATCH_TANK = {};
var GTB_SLAG_OIL = {};

function isLiquidTankName(name) {
    return name === "liquid-container" ||
        name === "liquid-tank" ||
        name === "reinforced-liquid-container" ||
        name === "reinforced-liquid-tank";
}

function isLiquidJunctionName(name) {
    return name === "liquid-junction" || name === "reinforced-liquid-junction";
}

function watchTankAdd(b, key) {
    if (b == null || key == null || key === "") return false;
    if (!isLiquidTankName(blockNameOf(b))) return false;
    GTB_WATCH_TANK[key] = b;
    return true;
}

function isSlagPusherToTank(nb, tank) {
    if (nb == null || tank == null || nb === tank) return false;
    try { if (nb.team !== tank.team) return false; } catch (eT) { return false; }
    if (Liquids == null || Liquids.slag == null) return false;
    if (liquidAmount(nb, Liquids.slag) <= 0.001) return false;
    try {
        var blk = nb.block;
        if (blk == null) return false;
        if (blk.rotate === true) {
            try { return typeof nb.front === "function" && nb.front() === tank; } catch (eF) { return false; }
        }
        if (blk.outputsLiquid === true) {
            try {
                if (typeof nb.link === "number" && nb.link !== -1) return false;
            } catch (eL) { }
            return true;
        }
    } catch (eB) { }
    return false;
}

function findSlagFeederForOilTank(tank) {
    if (tank == null || Liquids == null || Liquids.oil == null || Liquids.slag == null) return null;
    if (liquidAmount(tank, Liquids.oil) <= 0.001) return null;
    var prox = null;
    try { prox = tank.proximity; } catch (eP) { prox = null; }
    if (prox == null) return null;
    var n = seqSize(prox);
    for (var i = 0; i < n; i++) {
        var nb = seqGet(prox, i);
        if (nb == null || nb === tank) continue;
        try { if (nb.team !== tank.team) continue; } catch (eT1) { continue; }
        if (isSlagPusherToTank(nb, tank)) {
            return { feeder: nb, junc: null };
        }
        if (isLiquidJunctionName(blockNameOf(nb))) {
            var jprox = null;
            try { jprox = nb.proximity; } catch (eJP) { jprox = null; }
            if (jprox == null) continue;
            var jn = seqSize(jprox);
            for (var j = 0; j < jn; j++) {
                var src = seqGet(jprox, j);
                if (src == null || src === tank || src === nb) continue;
                try { if (src.team !== tank.team) continue; } catch (eT2) { continue; }
                if (liquidAmount(src, Liquids.slag) <= 0.001) continue;
                try {
                    if (typeof nb.getLiquidDestination === "function" && nb.getLiquidDestination(src, Liquids.slag) === tank) {
                        return { feeder: src, junc: nb };
                    }
                } catch (eDest) { }
            }
        }
    }
    return null;
}

function handleSlagOil(tank, hit, tankKey) {
    if (tank == null || hit == null || hit.feeder == null) return false;
    var bt = null;
    try { bt = tank.team; } catch (eTeam) { bt = null; }
    if (!isHumanTeam(bt)) return false;
    var feeder = hit.feeder;
    var fKey = "";
    try { fKey = tileKey(feeder.tile); } catch (eFK) { fKey = ""; }
    var jKey = "";
    try { if (hit.junc != null) jKey = tileKey(hit.junc.tile); } catch (eJK) { jKey = ""; }
    var owner = null;
    if (fKey !== "" && GTB.builders[fKey] != null) owner = GTB.builders[fKey];
    else if (jKey !== "" && GTB.builders[jKey] != null) owner = GTB.builders[jKey];
    if (isTrustedOwner(owner)) return false;
    var culprit = owner != null ? playerByOwner(owner) : null;
    if (culprit == null) culprit = playerByLastAccessed(feeder);
    if (culprit == null && hit.junc != null) culprit = playerByLastAccessed(hit.junc);
    if (culprit != null && isTrusted(culprit)) return false;
    var recKey = fKey !== "" ? fKey : tankKey;
    if (!isAuthority()) {
        if (GTB_SLAG_OIL[recKey] == null) {
            GTB_SLAG_OIL[recKey] = { byUs: false };
            clientTrigger(culprit, "slagOil", LIB.reasonText("slagOil"), tank.tile);
        }
        return false;
    }
    try {
        if (feeder.liquids != null && Liquids != null && Liquids.slag != null) {
            var amt = liquidAmount(feeder, Liquids.slag);
            if (amt > 0) feeder.liquids.remove(Liquids.slag, amt);
        }
    } catch (eDr) { }
    var off = setEnabled(feeder, false);
    if (GTB_SLAG_OIL[recKey] != null) return false;
    GTB_SLAG_OIL[recKey] = { byUs: off === true };
    dbg("slagOil blocked tank=" + tankKey + " feeder=" + fKey + " owner=" + (owner == null ? (culprit == null ? "-" : nameOf(culprit)) : owner.name));
    if (owner == null && culprit != null) {
        owner = { uuid: uuidOf(culprit), pid: playerIdOf(culprit), name: nameOf(culprit), host: isHost(culprit), trusted: isTrusted(culprit) };
    }
    punishBuilder(owner, LIB.reasonText("slagOil"), LIB.tr("gtb.msg.slagOilBlocked", "已拦截 ({0}) 矿渣通入石油储罐。", tankKey));
    return true;
}

function stepOilTank(b, key) {
    if (b == null) return;
    var bt = null;
    try { bt = b.team; } catch (eTeam) { bt = null; }
    if (!isHumanTeam(bt)) return;
    if (Liquids == null || Liquids.oil == null || Liquids.slag == null) return;
    if (liquidAmount(b, Liquids.oil) <= 0.001) return;
    var hit = findSlagFeederForOilTank(b);
    if (hit != null) handleSlagOil(b, hit, key);
}

function checkNearbyOilTanks(b) {
    if (b == null) return;
    var cfg0 = cfg();
    if (!cfg0.enable || !cfg0.bh.blastGen) return;
    var bname = blockNameOf(b);
    if (isLiquidTankName(bname)) {
        try { stepOilTank(b, tileKey(b.tile)); } catch (e1) { }
        return;
    }
    var prox = null;
    try { prox = b.proximity; } catch (eP) { prox = null; }
    if (prox == null) return;
    var n = seqSize(prox);
    for (var i = 0; i < n; i++) {
        var nb = seqGet(prox, i);
        if (nb == null) continue;
        var nbName = blockNameOf(nb);
        if (isLiquidTankName(nbName)) {
            try { stepOilTank(nb, tileKey(nb.tile)); } catch (e2) { }
        } else if (isLiquidJunctionName(nbName)) {
            var jprox = null;
            try { jprox = nb.proximity; } catch (eJP) { jprox = null; }
            if (jprox == null) continue;
            var jn = seqSize(jprox);
            for (var j = 0; j < jn; j++) {
                var tnb = seqGet(jprox, j);
                if (tnb != null && isLiquidTankName(blockNameOf(tnb))) {
                    try { stepOilTank(tnb, tileKey(tnb.tile)); } catch (e3) { }
                }
            }
        }
    }
}

// ---------------------------------------------------------------- 行为：AFK

function tickAfk(now) {
    var cfg0 = cfg();
    if (!cfg0.enable || !cfg0.bh.afk) return;
    var limit = cfg0.afkMinutes * 60000;
    eachPlayer(function (p) {
        var uuid = playerKey(p);
        if (uuid === "" || targetOf(p) !== "target") { if (uuid !== "") delete GTB.afk[uuid]; return; }
        var u = null;
        try { u = p.unit(); } catch (e) { u = null; }
        if (u == null) { delete GTB.afk[uuid]; return; }
        var ax = 0, ay = 0;
        try { ax = Number(u.aimX()); ay = Number(u.aimY()); } catch (e2) { delete GTB.afk[uuid]; return; }
        var rec = GTB.afk[uuid];
        if (rec == null) { GTB.afk[uuid] = { ax: ax, ay: ay, at: now }; return; }
        var moved = Math.abs(rec.ax - ax) > 0.5 || Math.abs(rec.ay - ay) > 0.5;
        if (moved) { rec.ax = ax; rec.ay = ay; rec.at = now; return; }
        if (now - rec.at >= limit) {
            delete GTB.afk[uuid];
            var detail = LIB.tr("gtb.msg.afkDetail", "{0}（{1} 分钟无操作）", LIB.reasonText("afk"), cfg0.afkMinutes);
            if (!isAuthority()) {
                clientTrigger(p, "afk", detail, null);
                return;
            }
            var nm = nameOf(p);
            try { p.kick(Packages.mindustry.net.Packets.KickReason.kick); } catch (e3) { logErr("踢出失败：" + e3); }
            broadcast(LIB.textKick(nm, detail));
        }
    });
}

// ---------------------------------------------------------------- /vote kick 观察

function readField(obj, name) {
    if (obj == null) return null;
    try {
        var v = obj[name];
        if (v != null) return v;
    } catch (e) { }
    try {
        var f = fieldByObject(obj, name);
        if (f == null) return null;
        f.setAccessible(true);
        return f.get(obj);
    } catch (e2) {
        return null;
    }
}

function tickVote() {
    var cfg0 = cfg();
    var ns = null;
    try { ns = Vars.netServer; } catch (e) { return; }
    if (ns == null) return;
    var cur = null;
    try { cur = ns.currentlyKicking; } catch (e2) { return; }
    if (cur == null) {
        if (GTB.vote != null) {
            var saved = GTB.vote;
            GTB.vote = null;
            var p = playerByUuid(saved.uuid);
            if (p != null) {
                restoreTeam(p);
                try { p.sendMessage(LIB.textVoteBack(saved.name)); } catch (e3) { }
            }
        }
        return;
    }
    if (!cfg0.enable || !cfg0.votekick) return;
    var target = readField(cur, "target");
    if (target == null) return;
    var uuid = uuidOf(target);
    if (uuid === "") return;
    if (GTB.vote != null && GTB.vote.uuid === uuid) return;
    if (GTB.vote != null) {
        var old = GTB.vote;
        GTB.vote = null;
        var op = playerByUuid(old.uuid);
        if (op != null) restoreTeam(op);
    }
    if (isTrusted(target)) return;
    if (String(target.team().name) === "derelict") return;
    var t = null;
    try { t = target.team(); } catch (e4) { t = null; }
    GTB.vote = { uuid: uuid, name: nameOf(target), team: t };
    if (toDerelict(target, LIB.tr("gtb.msg.reasonVote", "投票踢出期间暂转旁观"), true)) {
        broadcast(LIB.textVoteWatch(nameOf(target)));
    }
}

// ---------------------------------------------------------------- 管理员自动移出黑名单

function tickAdmins() {
    eachPlayer(function (p) {
        if (!isTrusted(p)) return;
        var uuid = uuidOf(p);
        var banned = isBanned(uuid);
        var hadTeam = GTB.origTeam[uuid] != null;
        if (!banned && !hadTeam) return;
        var back = false;
        if (banned) {
            removeBlacklist(uuid, LIB.tr("gtb.msg.reasonAdmin", "已是管理员"));
            back = hadTeam && GTB.origTeam[uuid] == null;
        }
        if (!back && hadTeam) back = restoreTeam(p);
        dbg("admin promoted " + nameOf(p) + " banned=" + banned + " team=" + back);
        if (!banned && back) {
            broadcast(LIB.textInfo(LIB.tr("gtb.msg.adminPromoted", "管理员 {0} 已恢复队伍。", nameOf(p))));
        }
        try { uiApi.rebuild(); } catch (e2) { }
    });
}

// ---------------------------------------------------------------- 加入 / 离开

function onJoin(p) {
    if (p == null) return;
    var auth = isAuthority();
    if (!auth && !isClientGuard()) return;
    var uuid = playerKey(p);
    if (uuid !== "") {
        GTB.joinedAt[uuid] = nowMs();
        delete GTB.afk[uuid];
    }
    var cfg0 = cfg();
    if (!cfg0.enable) return;
    if (!auth) {
        if (!isTrusted(p) && targetOf(p) === "target") firstMark(p);
        return;
    }
    if (isTrusted(p)) {
        if (isBanned(uuid)) removeBlacklist(uuid, isHost(p) ? LIB.tr("gtb.msg.reasonHost", "房主受信任") : LIB.tr("gtb.msg.reasonAdmin", "已是管理员"));
        if (!isHost(p) && cfg0.langMismatchNotice === true) checkHostLocaleMismatch(p);
        return;
    }
    if (isBanned(uuid)) {
        var e = LIB.findEntry(cfg0.blacklist, uuid);
        var reason = e == null ? LIB.tr("gtb.msg.reasonBlacklist", "黑名单") : LIB.trimStr(e.reason);
        if (toDerelict(p, reason)) {
            broadcast(LIB.textSpectate(nameOf(p), reason));
        }
        return;
    }
    var langBanned = false;
    if (LIB.langHit(cfg0, p.locale)) {
        if (cfg0.langMode === "ban") {
            var lr = LIB.reasonText("lang") + " (" + LIB.normLocale(p.locale) + ")";
            addBlacklist(uuid, nameOf(p), lr, true);
            broadcast(LIB.textBan(nameOf(p), lr));
            toDerelict(p, lr, true);
            langBanned = true;
        } else {
            addWatch(uuid, nameOf(p));
        }
    }
    if (!langBanned && !isHost(p) && cfg0.langMismatchNotice === true) checkHostLocaleMismatch(p);
    if (targetOf(p) === "target") firstMark(p);
}

function onLeave(p) {
    if (p == null) return;
    var uuid = playerKey(p);
    delete GTB.joinedAt[uuid];
    delete GTB.afk[uuid];
    delete GTB.origTeam[uuid];
    delete GTB.interactWarned[uuid];
    delete GTB_FIRST[uuid];
    delete GTB_CLIENT_CD[uuid];
    if (GTB.vote != null && GTB.vote.uuid === uuid) GTB.vote = null;
    try { GTB.win.clear(uuid); } catch (e) { }
}

// ---------------------------------------------------------------- 事件

// 拆方块的第一步：Build.beginBreak 把 tile 换成 ConstructBlock 后触发，此时方块还没被移除。
// 在这里判「进服第一个动作就是拆」，并当场把 ConstructBlock 换回原方块 —— 等于撤销这次拆除。
function onBuildBegin(e) {
    if (!isAuthority() && !isClientGuard()) return;
    if (inEditor()) return;
    if (e.breaking !== true) return;
    var cfg0 = cfg();
    if (!cfg0.enable) return;
    var p = null;
    try { var u = e.unit; if (u != null) p = u.getPlayer(); } catch (e0) { p = null; }
    if (p == null) return;
    try { firstBreakBegin(e, p); } catch (eB) { logErr("first break begin: " + eB); }
}

function onBuildEnd(e) {
    var auth = isAuthority();
    if (!auth && !isClientGuard()) return;
    if (inEditor()) return;                 // 编辑器：既不改 enabled，也不记建造者
    var cfg0 = cfg();
    if (!cfg0.enable) return;
    // 拆建筑（ConstructBlock.deconstructFinish 里 tile.remove() 之前触发，带 builder 单位）：
    // 只有「进服后第一个动作就是拆」要处置 —— 拉黑 + 通告 + 把建筑按原样放回去。
    if (e.breaking === true) {
        var tEnd = null, pend = null, kEnd = "";
        if (auth) {
            try { tEnd = e.tile; } catch (eT) { tEnd = null; }
            try { kEnd = tEnd == null ? "" : tileKey(tEnd); } catch (eK) { kEnd = ""; }
            if (kEnd !== "") pend = GTB_BREAK[kEnd] == null ? null : GTB_BREAK[kEnd];
        }
        if (pend != null) {
            // begin 时已经判过（人已拉黑）：只负责把方块放回去
            if (kEnd !== "") delete GTB_BREAK[kEnd];
            (function (tt, sp, kk) {
                Packages.arc.Core.app.post(function () {
                    try {
                        if (restoreTile(tt, sp)) {
                            broadcast(LIB.textInfo(LIB.tr("gtb.msg.restoredTile", "已还原 ({0}) 被拆建筑。", kk)));
                        }
                    } catch (e5) { logErr("restore post: " + e5); }
                });
            })(tEnd, pend.snap, kEnd);
            return;
        }
        var pb = null;
        try { var ub = e.unit; if (ub != null) pb = ub.getPlayer(); } catch (e0) { pb = null; }
        if (pb != null) { try { firstBreakCheck(e, pb); } catch (eB) { logErr("first break: " + eB); } }
        return;
    }
    var p = null;
    try {
        var u = e.unit;
        if (u != null) p = u.getPlayer();
    } catch (err) { p = null; }
    // 建造不计入「交互」：正常铺产线 10 秒 20 块很常见，计入会误伤；
    // 交互只统计方块配置 / 控单位 / 指挥（见 onConfig 与 UnitControlEvent/BuildingCommandEvent）。
    var b = null;
    try { b = e.tile == null ? null : e.tile.build; } catch (e2) { b = null; }
    if (p != null) {
        reportFirstAction(p, LIB.tr("gtb.act.build", "建造"), e.tile, b);
        firstClear(p);
    }
    if (b == null) return;
    var bk = tileKey(e.tile);
    if (bk !== "") {
        watchAdd(b, bk);
        watchTankAdd(b, bk);
    }
    var bname = "";
    try { bname = blockNameOf(b); } catch (e3) { bname = ""; }
    // 建造者要记全：钍堆、爆混发电机、液体管道/储罐的处置都得追得到人
    if (bk !== "" && p != null) {
        recordBuilder(bk, p);
    }
    var trusted = isTrusted(p);
    if (isLogicBuild(b)) {
        try { delete GTB_VIRUS[bk]; delete GTB_LOGIC_CODE[bk]; } catch (e9) { }
        if (!trusted) checkVirus(b, p);
    }
    if (bname === "thorium-reactor" && !trusted) { try { checkReactorNear(b, p); } catch (e4) { } }
    if (isBlastGenName(bname) && bk !== "" && !trusted && itemCount(b, Items.blastCompound) > 0) {
        try { handleBlastGen(b, bname, bk); } catch (e5) { logErr("blast gen on build: " + e5); }
    }
    if (!trusted && cfg0.bh.blastGen === true) {
        try { checkNearbyOilTanks(b); } catch (e6) { logErr("oil tank on build: " + e6); }
    }
}

function onConfig(e) {
    if (!isAuthority() && !isClientGuard()) return;
    if (inEditor()) return;
    var p = null;
    try { p = e.player; } catch (e1) { p = null; }
    var cfg0 = cfg();
    if (!cfg0.enable) return;
    if (p != null) {
        var b = null;
        try { b = e.tile == null ? null : e.tile.build; } catch (e2) { b = null; }
        var ck = tileKey(e.tile);
        var bname2 = "";
        var hasLq = false;
        if (b != null) {
            try { bname2 = blockNameOf(b); } catch (eB) { bname2 = ""; }
            try { hasLq = b.block != null && b.block.hasLiquids === true; } catch (eLq2) { hasLq = false; }
            if (ck !== "" && (isLogicBuild(b) || bname2 === "thorium-reactor" || isBlastGenName(bname2) || hasLq)) {
                watchAdd(b, ck);
                watchTankAdd(b, ck);
                recordBuilder(ck, p);
            }
        }
        var isFirstCfg = firstPending(p);
        reportFirstAction(p, LIB.tr("gtb.act.config", "更改设置"), e.tile, b);
        firstClear(p);
        if (isTrusted(p)) {
            if (ck !== "") {
                delete GTB_REACTORS[ck];
                delete GTB_GENS[ck];
                delete GTB_VIRUS[ck];
                delete GTB_LOGIC_CODE[ck];
                delete GTB_SLAG_OIL[ck];
                delete GTB_REACTOR_SKIP[ck];
            }
            return;
        }
        if (isFirstCfg && cfg0.bh.firstBreak === true && targetOf(p) === "target") {
            if (!isAuthority()) {
                clientTrigger(p, "firstBreak", LIB.reasonText("firstBreak"), e.tile);
            } else {
                punish(p, LIB.REASON.firstBreak);
            }
            return;
        }
        noteInteract(p, LIB.tr("gtb.msg.kindConfig", "配置"));
        if (targetOf(p) === "target" && b != null) {
            if (isLogicBuild(b)) { try { delete GTB_VIRUS[ck]; delete GTB_LOGIC_CODE[ck]; } catch (e9) { } checkVirus(b, p); }
            if (bname2 === "thorium-reactor") checkReactorNear(b, p);
            if (isBlastGenName(bname2) && ck !== "" && itemCount(b, Items.blastCompound) > 0) {
                handleBlastGen(b, bname2, ck);
            }
            if (cfg0.bh.blastGen === true) {
                try { checkNearbyOilTanks(b); } catch (e7) { logErr("oil tank on config: " + e7); }
            }
        }
    }
}

// 游戏默认封禁列表（vanillaBan 打开时以它为准）：每轮扫描缓存一次 uuid 集合
function refreshVanBan() {
    GTB.vanBan = {};
    var cfg0 = cfg();
    if (!cfg0.vanillaBan) return;
    try {
        if (Vars.netServer == null || Vars.netServer.admins == null) return;
        var seq = Vars.netServer.admins.getBanned();
        var n = seqSize(seq);
        for (var i = 0; i < n; i++) {
            var info = seqGet(seq, i);
            if (info == null) continue;
            try { GTB.vanBan[LIB.trimStr(info.id)] = true; } catch (e) { }
        }
    } catch (e2) { }
}

// 兜底：全图扫一遍已经存在的病毒逻辑（模组后加载 / 事件漏掉的情况）
var GTB_VIRUS = {};

function stepLogic(b, key) {
    if (b == null) return;
    var bt = null;
    try { bt = b.team; } catch (eTeam) { bt = null; }
    if (!isHumanTeam(bt)) return;
    if (isTrustedOwner(GTB.builders[key])) return;
    if (GTB_VIRUS[key] === true) return;
    var code = "";
    try { code = b.code == null ? "" : String(b.code); } catch (e3) { return; }
    if (GTB_LOGIC_CODE[key] === code) return;
    GTB_LOGIC_CODE[key] = code;
    if (!isVirusCode(code)) return;
    GTB.stat.virus = GTB.stat.virus + 1;
    var owner = GTB.builders[key];
    var op = owner == null ? null : playerByOwner(owner);
    // 停用与处置分开：没主 / 不在观察名单，也要把逻辑停掉
    checkVirus(b, op);
    if (isAuthority() && owner != null && op == null && !isTrustedOwner(owner)) addBlacklist(owner.uuid, owner.name, LIB.reasonText("virus"), true);
}

// ---- 事件驱动观察表：只盯「有可能出事」的三类方块 ----
// v160 里有 BlockBuildEndEvent / BlockDestroyEvent / Building.isValid，
// 但钍堆升温、发电机塞进爆混、网络改逻辑代码不会抛事件，世界处理器也会直接 setblock。
// 所以「有哪些目标」用事件 + 慢速增量补漏维护；「状态怎样」每秒只遍历这三张小表（几十~几百个），
// 不再每秒遍历整个 Groups.build（大地图 8000+ 个建筑）。
var GTB_WATCH = { react: {}, gen: {}, logic: {} };
var GTB_SWEEP = { i: 0, budget: 64, rounds: 0 };
var GTB_PERF = { scan: 0, worst: 0, builds: 0 };
var GTB_PUNISH = { n: 0, max: 6 };

function nowNanos() {
    if (SYS_CLS != null) {
        try { return Number(SYS_CLS.nanoTime()); } catch (e0) { }
    }
    try { return Packages.java.lang.System.nanoTime(); } catch (e) { return 0; }
}

function tileKeyOf(b, i) {
    try { return b.tile.x + "," + b.tile.y; } catch (e) { return "?" + i; }
}

function watchKind(b) {
    if (b == null) return "";
    var name = "";
    try { name = blockNameOf(b); } catch (e) { name = ""; }
    if (name !== "" && Object.prototype.hasOwnProperty.call(BLOCK_KIND_CACHE, name)) {
        return BLOCK_KIND_CACHE[name];
    }
    var kind = "";
    if (name === "thorium-reactor") kind = "react";
    else if (isBlastGenName(name)) kind = "gen";
    else if (name === "micro-processor" || name === "logic-processor" || name === "hyper-processor" || name === "world-processor" || isLogicBuild(b)) kind = "logic";
    if (name !== "") BLOCK_KIND_CACHE[name] = kind;
    return kind;
}

function watchAdd(b, key) {
    if (b == null || key == null || key === "") return "";
    var kind = watchKind(b);
    if (kind === "") return "";
    GTB_WATCH[kind][key] = b;
    return kind;
}

function watchDrop(key) {
    if (key == null || key === "") return;
    delete GTB_WATCH.react[key];
    delete GTB_WATCH.gen[key];
    delete GTB_WATCH.logic[key];
    delete GTB_WATCH_TANK[key];
    delete GTB_REACTORS[key];
    delete GTB_GENS[key];
    delete GTB_VIRUS[key];
    delete GTB_LOGIC_CODE[key];
    delete GTB_SLAG_OIL[key];
    delete GTB_REACTOR_SKIP[key];
    delete GTB.builders[key];
}

function watchCount() {
    var n = 0;
    for (var k1 in GTB_WATCH.react) if (GTB_WATCH.react.hasOwnProperty(k1)) n++;
    for (var k2 in GTB_WATCH.gen) if (GTB_WATCH.gen.hasOwnProperty(k2)) n++;
    for (var k3 in GTB_WATCH.logic) if (GTB_WATCH.logic.hasOwnProperty(k3)) n++;
    return n;
}

function watchLive(b) {
    if (b == null) return false;
    try { if (typeof b.isValid === "function" && b.isValid() !== true) return false; } catch (e1) { }
    try { if (b.tile == null || b.tile.build !== b) return false; } catch (e2) { }
    return true;
}

// 地图刚加载：把图上已有的三类建筑一次性登记进观察表
function seedWatch() {
    GTB_WATCH = { react: {}, gen: {}, logic: {} };
    GTB_WATCH_TANK = {};
    GTB_SWEEP.i = 0;
    GTB_SWEEP.rounds = 0;
    var arr = null;
    try { arr = Packages.mindustry.gen.Groups.build; } catch (e) { return 0; }
    var lt = isAuthority() ? null : localTeamOf();
    var n = seqSize(arr);
    for (var i = 0; i < n; i++) {
        var b = null;
        try { b = arr.index(i); } catch (e2) { continue; }
        if (b == null) continue;
        if (lt != null) {
            try { if (b.team !== lt) continue; } catch (eT) { continue; }
        }
        var kind = watchKind(b);
        if (kind !== "") {
            GTB_WATCH[kind][tileKeyOf(b, i)] = b;
            continue;
        }
        if (isLiquidTankName(blockNameOf(b))) {
            GTB_WATCH_TANK[tileKeyOf(b, i)] = b;
        }
    }
    return n;
}

// 增量补漏：每个 tick 最多登记 64 个建筑（~30s 绕完整张图，单次 <0.05ms），
// 兜住世界处理器 setblock 或错过的建造事件。只登记、不检查状态。
function sweepWorld() {
    var cfg0 = cfg();
    if (!cfg0.enable) return;
    if (!cfg0.bh.reactorBoom && !cfg0.bh.blastGen && !cfg0.bh.virus) return;
    var arr = null;
    try { arr = Packages.mindustry.gen.Groups.build; } catch (e) { return; }
    var n = seqSize(arr);
    if (n <= 0) { GTB_SWEEP.i = 0; return; }
    if (GTB_SWEEP.i >= n) { GTB_SWEEP.i = 0; GTB_SWEEP.rounds = GTB_SWEEP.rounds + 1; }
    var end = GTB_SWEEP.i + GTB_SWEEP.budget;
    if (end > n) end = n;
    var lt = isAuthority() ? null : localTeamOf();
    for (var i = GTB_SWEEP.i; i < end; i++) {
        var b = null;
        try { b = arr.index(i); } catch (e2) { continue; }
        if (b == null) continue;
        if (lt != null) {
            try { if (b.team !== lt) continue; } catch (eT) { continue; }
        }
        var kind = watchKind(b);
        if (kind !== "") {
            GTB_WATCH[kind][tileKeyOf(b, i)] = b;
            continue;
        }
        if (isLiquidTankName(blockNameOf(b))) {
            GTB_WATCH_TANK[tileKeyOf(b, i)] = b;
        }
    }
    GTB_SWEEP.i = end >= n ? 0 : end;
    if (end >= n) GTB_SWEEP.rounds = GTB_SWEEP.rounds + 1;
}

// 每秒一轮：只走观察表，不走 Groups.build。
function watchStep(now) {
    GTB_PUNISH.n = 0;
    refreshHumanTeams();
    var cfg0 = cfg();
    if (!cfg0.enable) return 0;
    var wantR = cfg0.bh.reactorBoom === true;
    var wantG = cfg0.bh.blastGen === true;
    var wantV = cfg0.bh.virus === true;
    var lt = isAuthority() ? null : localTeamOf();
    GTB.stat = { reactors: 0, hot: 0, logic: 0, virus: 0, gens: 0 };
    var t0 = nowNanos();
    var rMap = GTB_WATCH.react;
    for (var kr in rMap) {
        if (!rMap.hasOwnProperty(kr)) continue;
        var rb = rMap[kr];
        if (!watchLive(rb) || blockNameOf(rb) !== "thorium-reactor") { watchDrop(kr); continue; }
        if (lt != null) { try { if (rb.team !== lt) continue; } catch (eTr) { continue; } }
        GTB.stat.reactors = GTB.stat.reactors + 1;
        if (wantR) stepReactor(rb, kr);
    }
    var gMap = GTB_WATCH.gen;
    for (var kg in gMap) {
        if (!gMap.hasOwnProperty(kg)) continue;
        var gb = gMap[kg];
        var gname = watchLive(gb) ? blockNameOf(gb) : "";
        if (!isBlastGenName(gname)) { watchDrop(kg); continue; }
        if (lt != null) { try { if (gb.team !== lt) continue; } catch (eTg) { continue; } }
        GTB.stat.gens = GTB.stat.gens + 1;
        if (wantG) stepGen(gb, gname, kg);
    }
    if (wantG) {
        var tMap = GTB_WATCH_TANK;
        for (var kt in tMap) {
            if (!tMap.hasOwnProperty(kt)) continue;
            var tb = tMap[kt];
            if (!watchLive(tb) || !isLiquidTankName(blockNameOf(tb))) { watchDrop(kt); continue; }
            if (lt != null) { try { if (tb.team !== lt) continue; } catch (eTt) { continue; } }
            stepOilTank(tb, kt);
        }
    }
    var lMap = GTB_WATCH.logic;
    for (var kl in lMap) {
        if (!lMap.hasOwnProperty(kl)) continue;
        var lb = lMap[kl];
        if (!watchLive(lb) || !isLogicBuild(lb)) { watchDrop(kl); continue; }
        if (lt != null) { try { if (lb.team !== lt) continue; } catch (eTl) { continue; } }
        GTB.stat.logic = GTB.stat.logic + 1;
        if (wantV) stepLogic(lb, kl);
    }
    var ms = (nowNanos() - t0) / 1000000;
    GTB_PERF.scan = ms;
    GTB_PERF.builds = GTB.stat.reactors + GTB.stat.gens + GTB.stat.logic;
    if (ms > GTB_PERF.worst) GTB_PERF.worst = ms;
    if (ms >= 40) dbg("scan slow " + Math.round(ms) + "ms watch=" + GTB_PERF.builds + " react=" + GTB.stat.reactors + " logic=" + GTB.stat.logic);
    return GTB_PERF.builds;
}

function onBuildDestroy(e) {
    if (!isAuthority() && !isClientGuard()) return;
    if (inEditor()) return;
    var k = "";
    try { k = e.tile == null ? "" : tileKey(e.tile); } catch (err) { k = ""; }
    if (k !== "") watchDrop(k);
}

function tick() {
    var now = nowMs();
    if (now - GTB.lastTick < 250) return;
    GTB.lastTick = now;
    var auth = isAuthority();
    var cguard = !auth && isClientGuard();
    if (!auth && !cguard) {
        if (GTB_DBG_BUF.lines.length > 0 && now - GTB_DBG_BUF.at >= 500) dbgFlush();
        flushSettings(now);
        return;
    }
    // 攒批落盘：日志每 500ms 一次，设置变更最多每 1.5s 一次 autosave
    if (GTB_DBG_BUF.lines.length > 0 && now - GTB_DBG_BUF.at >= 500) dbgFlush();
    flushSettings(now);
    // 地图编辑器（单人沙盒）：整套防 grief 逻辑一行都不跑 —— 见 inEditor() 的注释。
    // 注意放在落盘之后：编辑器里改设置也得存得住，只是不扫世界。
    if (inEditor()) return;
    if (cguard) {
        try { scanVoteChat(now); } catch (eV) { }
        try { drainChatQueue(now); } catch (eQ) { logErr("chatQueue: " + eQ); }
        try { stepClientTeleportBreak(now); } catch (eTP) { logErr("tpBreak: " + eTP); }
    }
    try { sweepWorld(); } catch (eS) { logErr("sweep: " + eS); }
    if (auth) {
        try { tickVote(); } catch (e) { logErr("vote: " + e); }
        try { tickAdmins(); } catch (e2) { logErr("admins: " + e2); }
    }
    try { tickAfk(now); } catch (e3) { logErr("afk: " + e3); }
    // 1 秒一轮：只走三张观察表（不再扫全图）
    if (now - GTB.lastScan >= 1000) {
        GTB.lastScan = now;
        if (auth) { try { refreshVanBan(); } catch (e7) { } }
        try { watchStep(now); } catch (e4) { logErr("watch: " + e4); }
        try {
            expose("gtb.scan", "builds=" + nBuilds() + " watch=" + GTB_PERF.builds + " sweep=" + GTB_SWEEP.rounds
                + " react=" + GTB.stat.reactors + " hot=" + GTB.stat.hot
                + " logic=" + GTB.stat.logic + " virus=" + GTB.stat.virus + " gens=" + GTB.stat.gens
                + " ms=" + Math.round(GTB_PERF.scan) + " worst=" + Math.round(GTB_PERF.worst)
                + " reactBoom=" + (cfg().bh.reactorBoom ? 1 : 0) + " virusOn=" + (cfg().bh.virus ? 1 : 0));
        } catch (eX) { }
        if (now - GTB_DBG.lastBeat >= 10000) {
            GTB_DBG.lastBeat = now;
            var c = cfg();
            dbg("beat " + authInfo() + " en=" + (c.enable ? 1 : 0) + " cg=" + (c.clientAntiGrief ? 1 : 0) + " exSelf=" + (c.exemptSelf ? 1 : 0) + " tpBk=" + (c.clientTeleportBreak ? 1 : 0) + " players=" + playerCount()
                + " builds=" + nBuilds() + " watch=" + GTB_PERF.builds + " sweep=" + GTB_SWEEP.rounds
                + " react=" + GTB.stat.reactors + " hot=" + GTB.stat.hot
                + " logic=" + GTB.stat.logic + " virus=" + GTB.stat.virus
                + " scan=" + Math.round(GTB_PERF.scan) + "ms worst=" + Math.round(GTB_PERF.worst) + "ms"
                + " list=" + c.blacklist.length + " wlist=" + c.watch.length
                + " editor=" + (inEditor() ? 1 : 0));
            dbgFlush();
        }
    }
    if (auth) { try { applyBlacklistToOnline(); } catch (e6) { } }
}

// 配置变化/新加入的人：黑名单里的在线玩家一律旁观
function applyBlacklistToOnline() {
    var cfg0 = cfg();
    if (!cfg0.enable) return;
    eachPlayer(function (p) {
        if (isTrusted(p)) return;
        var uuid = uuidOf(p);
        if (!isBanned(uuid)) return;
        var t = null;
        try { t = p.team(); } catch (e) { return; }
        if (String(t.name) === "derelict") return;
        toDerelict(p, LIB.tr("gtb.msg.reasonBlacklist", "黑名单"), true);
    });
}

function bindEvents() {
    Events.on(ET.PlayerJoin, function (e) { try { onJoin(e.player); } catch (err) { logErr("join: " + err); } });
    Events.on(ET.PlayerLeave, function (e) { try { onLeave(e.player); } catch (err) { } });
    Events.on(ET.PlayerChatEvent, function (e) { try { onPeerChat(e.player, e.message); } catch (err) { } });
    Events.on(ET.BlockBuildEndEvent, function (e) { try { onBuildEnd(e); } catch (err) { logErr("build: " + err); } });
    // 拆除行为在「刚开始」就要判（Build.beginBreak 记完 ConstructBlock 后触发），不要等拆完
    Events.on(ET.BlockBuildBeginEvent, function (e) { try { onBuildBegin(e); } catch (err) { logErr("buildBegin: " + err); } });
    Events.on(ET.ConfigEvent, function (e) { try { onConfig(e); } catch (err) { logErr("config: " + err); } });
    Events.on(ET.BlockDestroyEvent, function (e) { try { onBuildDestroy(e); } catch (err) { } });
    Events.on(ET.UnitControlEvent, function (e) {
        try {
            if (e.player != null) {
                reportFirstAction(e.player, LIB.tr("gtb.msg.kindUnit", "控单位"), null, null);
                noteInteract(e.player, LIB.tr("gtb.msg.kindUnit", "控单位"));
            }
        } catch (err) { }
    });
    Events.on(ET.BuildingCommandEvent, function (e) {
        try {
            if (e.player != null) {
                var bt = null;
                try { bt = e.building != null ? e.building.tile : null; } catch (eB) { bt = null; }
                reportFirstAction(e.player, LIB.tr("gtb.msg.kindCommand", "指挥方块"), bt, e.building);
                noteInteract(e.player, LIB.tr("gtb.msg.kindCommand", "指挥方块"));
            }
        } catch (err) { }
    });
    Events.run(ET.Trigger.update, function () { try { tick(); } catch (err) { } });
    Events.on(ET.WorldLoadEvent, function () {
        GTB.builders = {};
        GTB.origTeam = {};
        GTB.vote = null;
        GTB.interactWarned = {};
        GTB.win.clearAll();
        GTB.afk = {};
        GTB_HUMAN_TEAMS = {};
        GTB_HUMAN_TEAMS_READY = false;
        GTB_REACTORS = {};
        GTB_GENS = {};
        GTB_VIRUS = {};
        GTB_LOGIC_CODE = {};
        GTB_WATCH = { react: {}, gen: {}, logic: {} };
        GTB_WATCH_TANK = {};
        GTB_SLAG_OIL = {};
        GTB_REACTOR_SKIP = {};
        GTB_CLIENT_SKIP = {};
        GTB_PEER_DETECT = {};
        GTB_CLIENT_TARGETS = {};
        GTB_ACTIVE_VOTE = { target: "", at: 0, voted: false, byGtb: false };
        GTB_CHAT_SCAN.lastHead = "";
        GTB_LOCALE_NOTICED = {};
        GTB_BCAST_CD = {};
        GTB_FIRST = {};
        GTB_BREAK = {};
        GTB_CHAT_QUEUE = [];
        GTB_CLIENT_CD = {};
        resetClientTeleportBreak();
        GTB_SWEEP.i = 0;
        GTB_SWEEP.rounds = 0;
        GTB.lastScan = 0;
        GTB.lastTick = 0;
        try { reload(); } catch (e) { }
        if (!GTB.tabHooked) { try { registerTabMenu(); } catch (eT) { } }
        var seeded = 0;
        if (!inEditor() && (isAuthority() || isClientGuard())) { try { seeded = seedWatch(); } catch (eS) { seeded = 0; } }
        dbg("world loaded " + authInfo() + " seeded=" + seeded + " watch=" + watchCount() + (inEditor() ? " editor=1（编辑器里本模组不工作）" : ""));
        try { dbgFlush(); } catch (e5) { }
        try { flushSettings(nowMs()); } catch (e6) { }
    });
}

// ---------------------------------------------------------------- 设置界面

function themeColor() {
    try {
        var hex = LIB.trimStr(cfg().theme);
        if (hex !== "") return Color.valueOf(hex);
    } catch (e) { }
    try { return Pal.accent.cpy().lerp(Color.white, 0.3); } catch (e2) { return Color.white; }
}

function emphColor() {
    try {
        var hex = LIB.trimStr(cfg().emph);
        if (hex !== "") return Color.valueOf(hex);
    } catch (e) { }
    try { return Pal.accent; } catch (e2) { return Color.white; }
}

function statusObj() {
    var o = { version: LIB.VERSION, authority: isAuthority(), localAdmin: isLocalClientAdmin(), players: [], blacklistN: 0, watchN: 0, vanillaBanN: 0, vanillaBanned: {} };
    try {
        var cfg0 = cfg();
        o.blacklistN = cfg0.blacklist.length;
        o.watchN = cfg0.watch.length;
        o.vanillaBanned = GTB.vanBan || {};
        if (cfg0.vanillaBan) {
            try { o.vanillaBanN = seqSize(Vars.netServer.admins.getBanned()); } catch (e) { o.vanillaBanN = 0; }
        }
        eachPlayer(function (p) {
            var team = "?";
            try { team = String(p.team().name); } catch (e) { }
            var loc = "";
            try { loc = String(p.locale == null ? "" : p.locale); } catch (e2) { loc = ""; }
            var isSelf = false;
            try { isSelf = Vars.player != null && p === Vars.player; } catch (e3) { isSelf = false; }
            o.players.push({
                id: playerIdOf(p),
                uuid: uuidOf(p),
                name: nameOf(p),
                admin: isAdmin(p),
                host: isHost(p),
                trusted: isTrusted(p),
                self: isSelf,
                locale: loc,
                team: team
            });
        });
    } catch (e3) { }
    return o;
}

// mod.hjson 里的 version（不能写正则字面量：v160.7 的 Rhino 会在构造期 codeBug）
function parseHjsonVersion(text) {
    var s = String(text == null ? "" : text);
    var i = s.indexOf("version");
    while (i >= 0) {
        var start = s.lastIndexOf("\n", i) + 1;
        var end = s.indexOf("\n", i);
        if (end < 0) end = s.length;
        var t = LIB.trimStr(s.substring(start, end));
        if (t.length > 8 && t.substring(0, 7) === "version") {
            var q1 = t.indexOf("\"");
            var q2 = q1 < 0 ? -1 : t.indexOf("\"", q1 + 1);
            if (q1 >= 0 && q2 > q1) return t.substring(q1 + 1, q2);
        }
        i = s.indexOf("version", i + 7);
    }
    return "";
}

// api.github.com 按 IP 限流（本机实测 403 rate limit exceeded），退一步读仓库里的 mod.hjson。
// raw.githubusercontent 走 CDN，没有这层限制，代价只是拿到的是 main 上的版本号。
function fetchRawVersion(tail, finish) {
    var url = "https://raw.githubusercontent.com/" + tail + "/main/GriefToBan/mod.hjson";
    try {
        Packages.arc.util.Http.get(url, function (res) {
            try {
                var v = parseHjsonVersion(String(res.getResultAsString()));
                if (v === "") { finish({ ok: false, latest: "", url: "", error: LIB.tr("gtb.update.noVer", "读不到版本号") }); return; }
                finish({ ok: true, latest: v, url: "https://github.com/" + tail + "/releases", error: "" });
            } catch (e2) {
                finish({ ok: false, latest: "", url: "", error: LIB.tr("gtb.update.parseErr", "解析失败：{0}", e2) });
            }
        }, function (err) {
            finish({ ok: false, latest: "", url: "", error: String(err) });
        });
    } catch (e3) {
        finish({ ok: false, latest: "", url: "", error: String(e3) });
    }
}

function checkUpdate(cb) {
    var done = false;
    function finish(r) {
        if (done) return;
        done = true;
        GTB.update = r;
        try { cb(r); } catch (e) { }
    }
    var repo = LIB.trimStr(cfg().repo);
    if (repo === "") { finish({ ok: false, latest: "", url: "", error: LIB.tr("gtb.update.noRepo", "没有配置仓库地址") }); return; }
    var api = repo;
    var tail = "";
    var gi = repo.indexOf("github.com");
    if (gi >= 0) {
        tail = repo.substring(gi + "github.com".length);
        if (tail.length > 0 && tail.charAt(0) === "/") tail = tail.substring(1);
        while (tail.length > 0 && tail.charAt(tail.length - 1) === "/") tail = tail.substring(0, tail.length - 1);
        if (tail.length > 4 && tail.substring(tail.length - 4) === ".git") tail = tail.substring(0, tail.length - 4);
        api = "https://api.github.com/repos/" + tail + "/releases/latest";
    }
    try {
        Packages.arc.util.Http.get(api, function (res) {
            try {
                var body = String(res.getResultAsString());
                var o = JSON.parse(body);
                var tag = o.tag_name == null ? "" : String(o.tag_name);
                if (tag.length > 1 && tag.charAt(0) === "v") tag = tag.substring(1);
                var url = o.html_url == null ? "" : String(o.html_url);
                finish({ ok: true, latest: tag, url: url, error: "" });
            } catch (e2) {
                finish({ ok: false, latest: "", url: "", error: LIB.tr("gtb.update.parseErr", "解析失败：{0}", e2) });
            }
        }, function (err) {
            dbg("update: api failed (" + String(err) + "), trying raw");
            if (tail !== "") { fetchRawVersion(tail, finish); return; }
            finish({ ok: false, latest: "", url: "", error: String(err) });
        });
    } catch (e3) {
        if (tail !== "") { fetchRawVersion(tail, finish); return; }
        finish({ ok: false, latest: "", url: "", error: String(e3) });
    }
}

// 纯客户端（连别人的服）改不了名单，界面点了要给一句真话
function noAuth() {
    try { if (Vars.ui != null) Vars.ui.showText("Grief to Ban", LIB.tr("gtb.err.noAuth", "仅房主或服务端可修改名单。")); } catch (e) { }
    return false;
}

function openColorPicker(initHex, cb) {
    try {
        if (Vars.ui == null || Vars.ui.picker == null) return false;
        var col = null;
        var raw = LIB.trimStr(initHex);
        if (raw !== "") {
            try { col = Color.valueOf(raw); } catch (e1) { col = null; }
        }
        if (col == null) col = themeColor();
        if (col == null) col = Color.white;
        var onPick = function (picked) {
            try {
                if (picked == null) return;
                var s = String(picked.toString()).toLowerCase();
                if (s.length >= 6 && cb != null) cb(s.substring(0, 6));
            } catch (e2) { logErr("pickColor cb: " + e2); }
        };
        try {
            Vars.ui.picker.show(col, false, new Packages.arc.func.Cons({ get: onPick }));
            return true;
        } catch (e3) {
            Vars.ui.picker.show(col, false, onPick);
            return true;
        }
    } catch (e4) {
        logErr("openColorPicker: " + e4);
        return false;
    }
}

// 界面上的「写入自检」：写一个临时键、读回来、删掉，证明 Core.settings 真的能落盘
function selfTestWrite() {
    var key = "grief-to-ban.selftest";
    var val = "gtb-" + nowMs();
    var got = "";
    try {
        Core.settings.put(key, val);
        got = Core.settings.getString(key, "");
        try { Core.settings.remove(key); } catch (e1) { }
        try { Core.settings.autosave(); } catch (e2) { }
    } catch (e) {
        dbg("testWrite crash " + e);
        return LIB.tr("gtb.selftest.crash", "写入崩溃：{0}", e);
    }
    var ok = got === val;
    dbg("testWrite ok=" + ok + " want=" + val + " got=" + got);
    if (ok) return LIB.tr("gtb.selftest.ok", "写入自检通过（{0} 字符一致）", val.length);
    return LIB.tr("gtb.selftest.fail", "写入自检失败：写入 [{0}]，读回 [{1}]", val, got);
}

var uiApi = {
    lib: LIB,
    tr: function (key, fallback, a0, a1, a2, a3) { return LIB.tr(key, fallback, a0, a1, a2, a3); },
    cfg: function () { return cfg(); },
    set: function (key, value) { swrite(key, value); reload(); },
    setList: function (key, arr) { swrite(key, LIB.dumpJsonArray(arr)); reload(); },
    changed: function () { reload(); },
    rebuild: function (target) {
        var t0 = target == null ? null : target;
        if (t0 == null && GTB.catHost == null && GTB.uiHost == null && GTB.listHost == null) return;
        try {
            Core.app.post(function () {
                var done = [];
                function runSettings(h) {
                    if (h == null) return;
                    for (var i = 0; i < done.length; i++) {
                        if (done[i] === h) return;
                    }
                    done.push(h);
                    try { buildSettingsTable(h); } catch (e) { logErr("rebuild: " + e); }
                }
                if (t0 != null && t0 !== GTB.listHost) runSettings(t0);
                runSettings(GTB.catHost);
                runSettings(GTB.uiHost);
                if (GTB.listHost != null) {
                    try { buildBlacklistTable(GTB.listHost); } catch (e2) { logErr("rebuild list: " + e2); }
                }
            });
        } catch (e3) { }
    },
    isAuthority: function () { return isAuthority(); },
    openBlacklist: function () { openBlacklistDialog(); },
    pickColor: function (initHex, cb) { return openColorPicker(initHex, cb); },
    formatIcons: function (s) { return formatIcons(s); },
    theme: function () { return themeColor(); },
    emph: function () { return emphColor(); },
    status: function () { return statusObj(); },
    // 名单动作成功后必须重画：不然「加进去了但列表还是空的」看起来像没写入
    addBlacklist: function (uuid, name, reason) {
        if (!isAuthority()) return noAuth();
        var r = addBlacklist(uuid, LIB.safeName(name), reason == null ? LIB.tr("gtb.msg.reasonManual", "手动") : reason, false);
        uiApi.rebuild();
        return r;
    },
    removeBlacklist: function (uuid) { if (!isAuthority()) return noAuth(); var r = removeBlacklist(uuid, LIB.tr("gtb.msg.reasonManual", "手动")); uiApi.rebuild(); return r; },
    addWatch: function (uuid, name) { if (!isAuthority()) return noAuth(); var r = addWatch(uuid, name == null ? LIB.shortId(uuid) : LIB.safeName(name)); uiApi.rebuild(); return r; },
    removeWatch: function (uuid) { if (!isAuthority()) return noAuth(); var r = removeWatch(uuid); uiApi.rebuild(); return r; },
    unbanVanilla: function (uuid) {
        if (!isAuthority()) return noAuth();
        var r = unbanVanilla(uuid);
        refreshVanBan();
        uiApi.rebuild();
        return r;
    },
    switchPlayerTeam: function (id, uuid, teamName) {
        var tp = findOnlinePlayer(id, uuid);
        var ok = switchPlayerTeam(tp, teamName);
        if (ok) uiApi.rebuild();
        return ok;
    },
    openTeamPicker: function (id, uuid, name) { return openTeamPickerDialog(id, uuid, name); },
    checkUpdate: function (cb) { checkUpdate(cb); },
    authInfo: function () { return authInfo(); },
    diag: function () { return diagText(); },
    logPath: function () { var f = dbgFile(); return f == null ? "" : String(f.absolutePath()); },
    logText: function () { return dbgText(); },
    clearLog: function () { dbgClear(); return LIB.tr("gtb.log.cleared", "日志已清空"); },
    testWrite: function () { return selfTestWrite(); },
    notice: function (text) {
        try { if (Vars.ui != null) Vars.ui.showText("Grief to Ban", String(text)); } catch (e) { }
    }
};

function buildSettingsTable(t) {
    try { t.clearChildren(); } catch (e) { }
    if (UIMOD == null) {
        try { t.add("[scarlet]" + LIB.tr("gtb.err.noUi", "gtb-ui.js 没有加载")).row(); } catch (e2) { }
        return;
    }
    var mk = function () { return new Packages.arc.scene.ui.layout.Table(); };
    try {
        UIMOD.build(t, mk, uiApi);
        try { t.invalidateHierarchy(); } catch (eInv) { }
    } catch (e3) {
        logErr("界面构建失败：" + e3);
        try { t.add("[scarlet]" + LIB.tr("gtb.err.uiBuild", "界面构建失败：{0}", e3)).row(); } catch (e4) { }
    }
}

function buildCategory() {
    if (GTB.registered === true) return;
    if (Vars.ui == null) return;
    try {
        if (Vars.ui.settings == null) return;
    } catch (e) { return; }
    var icon = null;
    try { icon = Packages.mindustry.gen.Icon.hammer; } catch (e2) { icon = null; }
    var builder = function (t) {
        GTB.catHost = t;
        buildSettingsTable(t);
    };
    try {
        if (icon != null) Vars.ui.settings.addCategory("Grief to Ban", icon, builder);
        else Vars.ui.settings.addCategory("Grief to Ban", builder);
        GTB.registered = true;
        try {
            Vars.ui.settings.shown(function () {
                if (GTB.catHost != null) {
                    try {
                        Core.app.post(function () {
                            if (GTB.catHost != null) {
                                try { buildSettingsTable(GTB.catHost); } catch (eSh1) { logErr("settings shown rebuild: " + eSh1); }
                            }
                        });
                    } catch (eSh2) {
                        try { buildSettingsTable(GTB.catHost); } catch (eSh3) { }
                    }
                }
            });
        } catch (eSh) { }
        logInfo("设置分类已注册");
    } catch (e3) {
        logErr("注册设置分类失败：" + e3);
    }
}

function buildBlacklistTable(t) {
    GTB.listHost = t;
    try { t.clearChildren(); } catch (e) { }
    if (UIMOD == null || typeof UIMOD.buildBlacklist !== "function") {
        try { t.add("[scarlet]" + LIB.tr("gtb.err.noBlacklistUi", "gtb-ui.js 黑名单界面不可用")).row(); } catch (e2) { }
        return;
    }
    var mk = function () { return new Packages.arc.scene.ui.layout.Table(); };
    try {
        UIMOD.buildBlacklist(t, mk, uiApi);
        try { t.invalidateHierarchy(); } catch (eInv) { }
    } catch (e3) {
        logErr("黑名单界面构建失败：" + e3);
        try { t.add("[scarlet]" + LIB.tr("gtb.err.uiBuild", "界面构建失败：{0}", e3)).row(); } catch (e4) { }
    }
}

function openBlacklistDialog() {
    try {
        if (GTB.listDialog != null && GTB.listHost != null) {
            buildBlacklistTable(GTB.listHost);
            GTB.listDialog.show();
            return;
        }
        var d = new Packages.arc.scene.ui.Dialog(LIB.tr("gtb.dialog.blacklist", "GTB 黑名单管理"));
        var host = new Packages.arc.scene.ui.layout.Table();
        GTB.listDialog = d;
        buildBlacklistTable(host);
        try { d.cont.pane(host).width(640).height(480).row(); }
        catch (ep) { d.cont.add(host).row(); }
        d.buttons.button(LIB.tr("gtb.btn.close", "关闭"), function () {
            d.hide();
        }).width(120);
        try {
            d.hidden(function () {
                if (GTB.listDialog === d) {
                    GTB.listHost = null;
                    GTB.listDialog = null;
                }
            });
        } catch (eH) { }
        try { d.closeOnBack(); } catch (eEsc) { }
        d.show();
        dbg("blacklist dialog opened");
    } catch (e) {
        logErr("打开黑名单窗失败：" + e);
        try { if (Vars.ui != null) Vars.ui.showText("Grief to Ban", LIB.tr("gtb.err.openBlacklist", "打开黑名单窗失败：{0}", e)); } catch (e2) { }
    }
}

function registerTabMenu() {
    if (GTB.tabHooked === true) return true;
    var ui = null;
    try { ui = Vars.ui; } catch (e) { ui = null; }
    if (ui == null) return false;
    var hg = null;
    try { hg = ui.hudGroup; } catch (e2) { hg = null; }
    if (hg == null) return false;
    var pl = null;
    try { pl = hg.find("playerlist"); } catch (e3) { pl = null; }
    if (pl == null) return false;
    var menu = null;
    try { menu = pl.find("menu"); } catch (e4) { menu = null; }
    if (menu == null) return false;
    try {
        if (menu.find("gtb-blacklist-btn") != null) {
            GTB.tabHooked = true;
            return true;
        }
    } catch (e5) { }
    try {
        menu.row();
        var label = LIB.tr("gtb.tab.blacklist", "GTB 黑名单");
        var icon = null;
        try { icon = Packages.mindustry.gen.Icon.hammer; } catch (e6) { icon = null; }
        var cell = null;
        if (icon != null) {
            try { cell = menu.button(label, icon, openBlacklistDialog); }
            catch (e7) { cell = menu.button(label, openBlacklistDialog); }
        } else {
            cell = menu.button(label, openBlacklistDialog);
        }
        try {
            var btn = cell.get();
            if (btn != null) btn.name = "gtb-blacklist-btn";
        } catch (e8) { }
        try { cell.colspan(3).growX().height(46).padTop(4); } catch (e9) { }
        GTB.tabHooked = true;
        logInfo("Tab 玩家列表黑名单按钮已挂");
        return true;
    } catch (e10) {
        logErr("挂 Tab 黑名单按钮失败：" + e10);
        return false;
    }
}

function registerSettings() {
    Events.on(ET.ClientLoadEvent, function () {
        try { buildCategory(); } catch (e) { logErr("注册设置分类：" + e); }
        try { registerPauseMenu(); } catch (e2) { logErr("暂停菜单：" + e2); }
        try { registerTabMenu(); } catch (e3) { logErr("Tab 菜单：" + e3); }
        try { autoUpdateNotice(); } catch (e4) { }
    });
    // 单机 / 房主这边 ClientLoadEvent 可能已经走过了，先补一次
    try { buildCategory(); } catch (e5) { }
    try { registerPauseMenu(); } catch (e6) { }
    try { registerTabMenu(); } catch (e7) { }
    try { autoUpdateNotice(); } catch (e8) { }
}

// ---------------------------------------------------------------- 暂停菜单入口

function openGtbDialog() {
    try {
        var d = new Packages.arc.scene.ui.Dialog("Grief to Ban");
        var host = new Packages.arc.scene.ui.layout.Table();
        GTB.uiHost = host;
        buildSettingsTable(host);
        try { d.cont.pane(host).width(640).height(500).row(); }
        catch (ep) { d.cont.add(host).row(); }
        d.buttons.button(LIB.tr("gtb.btn.manageBlacklist", "管理黑名单"), openBlacklistDialog).width(140);
        d.buttons.button(LIB.tr("gtb.btn.close", "关闭"), function () { d.hide(); }).width(110);
        try {
            d.hidden(function () {
                if (GTB.uiHost === host) GTB.uiHost = null;
            });
        } catch (eH) { }
        try { d.closeOnBack(); } catch (eEsc) { }
        d.show();
        dbg("pause dialog opened");
    } catch (e) {
        logErr("打开设置窗失败：" + e);
        try { if (Vars.ui != null) Vars.ui.showText("Grief to Ban", LIB.tr("gtb.err.openSettings", "打开设置窗失败：{0}", e)); } catch (e2) { }
    }
}

function addPauseEntry(pd) {
    if (pd == null) return false;
    try {
        if (pd.cont == null) return false;
        pd.cont.row();
        var icon = null;
        try { icon = Packages.mindustry.gen.Icon.hammer; } catch (e1) { icon = null; }
        if (icon != null) {
            try {
                // 带锤子图标（Icon 实现了 Drawable，Table.button(text, image, clicked)）
                pd.cont.button("Grief to Ban", icon, openGtbDialog).size(220, 50).pad(5);
                return true;
            } catch (e2) { logErr("暂停菜单图标失败，退回纯文字：" + e2); }
        }
        pd.cont.button("Grief to Ban", openGtbDialog).size(220, 50).pad(5);
        return true;
    } catch (e) {
        logErr("暂停菜单条目失败：" + e);
        return false;
    }
}

function registerPauseMenu() {
    var ui = null;
    try { ui = Vars.ui; } catch (e) { ui = null; }
    if (ui == null) return false;
    var pd = null;
    try { pd = ui.paused; } catch (e2) { pd = null; }
    if (pd == null) return false;
    if (GTB.pauseHooked === true) return true;
    try {
        pd.shown(function () {
            // PausedDialog 每次 show 都 rebuild + clearChildren，所以每次都重挂一遍
            try { Core.app.post(function () { addPauseEntry(pd); }); } catch (e3) { addPauseEntry(pd); }
        });
        GTB.pauseHooked = true;
        logInfo("暂停菜单入口已挂");
        return true;
    } catch (e4) {
        logErr("挂暂停菜单失败：" + e4);
        return false;
    }
}

// ---------------------------------------------------------------- 更新检查（进服/建房时自动跑一次）

function autoUpdateNotice() {
    if (GTB.cfg != null && GTB.cfg.updateCheck !== true) return;
    try {
        checkUpdate(function (r) {
            try {
                if (r == null) { dbg("update: no result"); return; }
                if (r.ok !== true) {
                    var msg = String(r.error);
                    if (msg.indexOf("404") >= 0) dbg("update: repo has no release yet");
                    else dbg("update: check failed " + msg);
                    return;
                }
                if (LIB.newerAvailable(LIB.VERSION, r.latest)) {
                    dbg("update available " + r.latest + " " + r.url);
                    logInfo("update available v" + r.latest + " (" + r.url + ")");
                    try {
                        if (Vars.player != null && Vars.player.isLocal() === true) {
                            Vars.player.sendMessage(LIB.textInfo(LIB.tr("gtb.msg.updateAvail", "Grief to Ban 有新版本 v{0}：{1}", r.latest, r.url)));
                        }
                    } catch (eP) { }
                } else {
                    dbg("update: latest=" + r.latest + " current=" + LIB.VERSION);
                }
            } catch (e) { dbg("update cb crash " + e); }
        });
    } catch (e2) { dbg("update crash " + e2); }
}

// ---------------------------------------------------------------- 自检（服务器探针用）

function selfTest() {
    var fails = [];
    var lines = [];
    function chk(cond, label) { lines.push((cond ? "ok " : "FAIL ") + label); if (!cond) fails.push(label); }
    chk(LIB.trimStr("  a ") === "a", "lib.trim");
    chk(LIB.safeName("[scarlet]bob[white]") === "bob", "lib.safeName");
    chk(LIB.localeInList("zh_CN", "zh_cn,en"), "lib.localeInList");
    var w = new LIB.Window(1000);
    w.hit("k", 1000); w.hit("k", 1500);
    chk(w.count("k", 1800) === 2, "lib.Window.count");
    chk(w.count("k", 2600) === 0, "lib.Window.expire");
    chk(LIB.cmpVersion("1.2.10", "1.2.9") === 1, "lib.cmpVersion");
    var c = LIB.readConfig(function () { return undefined; });
    chk(c.enable === true && c.langMode === "off" && c.thReactorNear === 30 && c.exemptSelf === true, "lib.readConfig defaults");
    chk(LIB.dumpBehaviors(c.bh) === LIB.dumpBehaviors(LIB.DEFAULTS.bh), "lib.behaviors roundtrip");
    chk(LIB.isVirusProbe === undefined, "no stray export");
    // gtb-ui.js 在 main.js:8 就 require 了：这条同时证明"界面模块能在 Rhino 里解析并导出 build"
    chk(UIMOD != null && typeof UIMOD.build === "function", "ui module build()");
    chk(UIMOD != null && typeof UIMOD.buildBlacklist === "function", "ui module buildBlacklist()");
    chk(LIB.interactAction(19, 40, 20) === "none", "interactAction <20 none");
    chk(LIB.interactAction(20, 40, 20) === "warn", "interactAction 20..39 warn");
    chk(LIB.interactAction(39, 40, 20) === "warn", "interactAction 39 warn");
    chk(LIB.interactAction(40, 40, 20) === "ban", "interactAction >=40 ban");
    chk(LIB.matchesPlayerQuery({ name: "[scarlet]Alice", uuid: "abc123" }, "alice") === true, "matchesPlayerQuery");
    chk(typeof isTrusted === "function" && typeof isHumanTeam === "function", "permission & team helpers");
    chk(typeof openColorPicker === "function", "color picker helper");
    chk(LIB.VANILLA_SWATCHES != null && LIB.VANILLA_SWATCHES.length === 14, "vanilla swatches");
    chk(LIB.COLOR_PRESETS != null && LIB.COLOR_PRESETS.length === 8, "color presets");
    chk(LIB.tr("gtb.nonexistent.key", "fallback {0}", 42) === "fallback 42", "lib.tr fallback");
    chk(LIB.parseStringArray('["a","b"]', []).length === 2, "lib.parseStringArray");
    chk(LIB.formatClientCmd("[GTB]:zoom:{pos} #{id} {reason}", { x: 10, y: 20, id: "7", reason: "boom" }) === "[GTB]:zoom:(10,20) #7 boom", "lib.formatClientCmd");
    chk(LIB.localeMatches("en_US", "en") === true && LIB.localeMatches("zh_CN", "zh_TW") === false, "lib.localeMatches");
    chk(LIB.parseAdminActionCmd("@team derelict").action === "switchTeam", "lib.parseAdminActionCmd");
    chk(typeof isClientGuard === "function" && typeof clientTrigger === "function" && typeof drainChatQueue === "function" && typeof formatIcons === "function", "client anti-grief helpers");
    chk(typeof queueClientTeleportBreak === "function" && typeof stepClientTeleportBreak === "function" && LIB.DEFAULTS.clientTeleportBreak === false, "client teleport-break helpers");
    chk(typeof isLocalClientAdmin === "function" && typeof canSwitchTeam === "function" && typeof switchPlayerTeam === "function", "admin team-switch helpers");
    chk(typeof hostLocale === "function" && typeof checkHostLocaleMismatch === "function", "host locale mismatch helpers");
    chk(typeof playerByLastAccessed === "function" && typeof isLiquidTankName === "function" && typeof stepOilTank === "function", "oil-slag tank helpers");
    chk(typeof onPeerChat === "function" && typeof scanVoteChat === "function" && typeof tryQueueAutoVoteYes === "function" && typeof broadcastThrottled === "function", "dedup & auto-vote helpers");
    chk(LIB.parseDetectCoords("[GTBDetect]\uE88A(12,34)").chunk === "1,3", "lib.parseDetectCoords");
    chk(LIB.parseVoteChatLine("Bob has voted on kicking Alice. (1/2)").kind === "active", "lib.parseVoteChatLine");
    chk(typeof reportFirstAction === "function" && LIB.textFirstAction("Bob", "建造").indexOf("Bob") >= 0, "first-action report helpers");
    chk(isLiquidTankName("liquid-container") && isLiquidTankName("liquid-tank") && isLiquidTankName("reinforced-liquid-container") && isLiquidTankName("reinforced-liquid-tank"), "4 liquid tank names");
    chk(typeof LIB.REASON.slagOil === "string" && LIB.REASON.slagOil.length > 0, "slagOil reason");
    chk(typeof dbg === "function" && typeof authInfo === "function", "debug helpers");
    try { chk(diagText().indexOf("auth=") >= 0, "diag text"); } catch (eD) { lines.push("FAIL diag: " + eD); fails.push("diag"); }
    chk(readNum({ heat: 0.5 }, "heat", 0) === 0.5, "readNum public field");
    chk(isLogicBuild({ block: Packages.mindustry.content.Blocks.microProcessor }) === true, "isLogicBuild by block");
    try {
        var gb = Packages.mindustry.gen.Groups.build;
        chk(seqSize(gb) >= 0, "seq size");
        chk(seqGet(gb, 0) !== undefined, "seq get/index");
        chk(seqGet({ index: function (i) { return i === 0 ? "x" : null; } }, 0) === "x", "seqGet 先走 index()（EntityGroup 没有 get）");
        chk(typeof watchStep === "function" && typeof inEditor === "function" && typeof flushSettings === "function", "perf/editor helpers");
        chk(watchKind(null) === "" && watchCount() === 0, "watch starts empty");
        chk(typeof watchDrop === "function" && typeof watchAdd === "function", "watch registry helpers");
    chk(typeof firstBreakCheck === "function" && typeof restoreTile === "function" && typeof tileSnapshot === "function", "first-break helpers");
    chk(typeof firstRecent === "function" && typeof itemSnapshot === "function" && typeof liquidSnapshot === "function" && typeof restoreInventory === "function", "first-break window / inventory helpers");
    chk(firstPending(null) === false && firstRecent(null, 10) === false, "first-break starts clean");
    } catch (eQ) { lines.push("FAIL seq: " + eQ); fails.push("seq"); }
    // 黑名单落盘这条路：写进去 → 从 Core.settings 读回 → 再删掉（只在 GTB_SELFTEST 时跑）
    try {
        var beforeN = cfg().blacklist.length;
        addBlacklist("selftest-uuid", "SelfTest", "自检", true);
        var raw = "";
        try { raw = String(Core.settings.getString(LIB.KEYS.blacklist, "")); } catch (eR) { raw = ""; }
        chk(raw.indexOf("selftest-uuid") >= 0, "blacklist persisted");
        removeBlacklist("selftest-uuid", "自检");
        chk(cfg().blacklist.length === beforeN, "blacklist removed");
    } catch (eBL) { lines.push("FAIL blacklist: " + eBL); fails.push("blacklist"); }
    var f = findFieldByName("mindustry.gen.Building", "enabled");
    chk(f != null, "field gen.Building.enabled");
    if (f != null) {
        try { chk((f.getModifiers() & 1) !== 0, "enabled is public"); } catch (e1) { lines.push("FAIL enabled publics: " + e1); fails.push("enabled public"); }
        try { chk(String(f.getType().getName()) === "boolean", "enabled is boolean"); } catch (e2) { lines.push("FAIL enabled type: " + e2); fails.push("enabled type"); }
    }
    chk(findFieldByName("mindustry.core.NetServer$VoteSession", "target") != null, "field VoteSession.target");
    chk(getEnabled({ enabled: true }) === true && getEnabled({ enabled: false }) === false, "enabled reader");
    chk(setEnabled({}, true) === true, "enabled writer");
    try { chk(Packages.mindustry.content.Items.blastCompound != null, "item blastCompound"); } catch (e) { lines.push("FAIL item: " + e); fails.push("item"); }
    try { chk(Packages.mindustry.content.Blocks.thoriumReactor != null, "block thoriumReactor"); } catch (e) { lines.push("FAIL block: " + e); fails.push("block"); }
    try { chk(Packages.mindustry.world.blocks.logic.LogicBlock.LogicBuild != null, "class LogicBuild"); } catch (e) { lines.push("FAIL logic: " + e); fails.push("logic"); }
    try { chk(Packages.arc.util.Http != null, "http"); } catch (e) { lines.push("FAIL http: " + e); fails.push("http"); }
    chk(parseHjsonVersion('name: "x"\nversion: "0.1.2"\nminGameVersion: "146"') === "0.1.2", "hjson version");
    chk(parseHjsonVersion('minGameVersion: "146"') === "", "hjson skips minGameVersion");
    chk(isVirusCode("ucontrol build 1 2 @micro-processor 0 @this") === true, "virus detect true");
    chk(isVirusCode("  ucontrol\t\tbuild   1 2 @micro-processor 0 @this  ") === true, "virus detect multi-whitespace");
    chk(isVirusCode("ucontrol build 1 2 @conveyor 0 0 # @this") === false, "virus ignores inline comment");
    chk(isVirusCode("ucontrol build 1 2 @micro-processor 0 @thisVar") === false, "virus requires exact @this token");
    chk(isVirusCode("sensor x core1 @copper") === false, "virus detect false");
    var tag = fails.length === 0 ? "OK" : "FAIL";
    logInfo("selftest " + tag + " (" + fails.length + " fail)\n" + lines.join("\n"));
}

function selftestIfAsked() {
    var v = null;
    try { v = String(Packages.java.lang.System.getenv("GTB_SELFTEST")); } catch (e) { v = null; }
    if (v == null || v === "null" || v === "") return;
    try { selfTest(); } catch (e) { logErr("selftest crashed: " + e); }
    try { Core.app.exit(); } catch (e2) { }
}

// ---------------------------------------------------------------- 启动

function init() {
    try { LIB.setTranslator(bundleTr); } catch (eTr) { }
    try { reload(); } catch (e) { logErr("读取配置失败：" + e); }
    try { bindEvents(); } catch (e2) { logErr("绑定事件失败：" + e2); }
    try { registerSettings(); } catch (e3) { }
    dbg("init v" + LIB.VERSION + " " + authInfo());
    GTB_DBG.lastBeat = nowMs();
    logInfo("Grief to Ban v" + LIB.VERSION + " 已加载（enable=" + (GTB.cfg == null ? "?" : GTB.cfg.enable) + "，黑名单 " + (GTB.cfg == null ? 0 : GTB.cfg.blacklist.length) + " 条）");
    selftestIfAsked();
}

init();
