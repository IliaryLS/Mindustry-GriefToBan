// Grief to Ban · 设置界面与专用黑名单管理页
// 纯 ES5（Rhino）：只用 var / function / prototype，不用 const / let / 箭头函数 / 模板字符串 / for-of。
// 禁止正则字面量（Rhino 构造期会 FAILED ASSERTION: invalid bytecode）—— hex 校验一律手写扫描。
// 所有 Java 侧访问（atlas / Tex / Icon / Pal / Vars.ui）都包 try/catch：无头环境建不出控件也不该抛。
//
// 由 main.js 调用：
//   build(t, mk, api)           —— 设置分页页面
//   buildBlacklist(t, mk, api)  —— 专用黑名单管理页（Tab 玩家列表与设置页快捷入口共用）
// 结尾：module.exports = { build: build, buildBlacklist: buildBlacklist };

var ROW_W = 560;
var CARD_INNER_W = 532;
var LABEL_W = 128;
var DEF_THEME = "8abcd1";
var DEF_EMPH = "ffd37f";
var MANUAL_REASON = "手动拉黑";

// 跨重建保留的界面状态
var CUR_TAB = "general";
var LIST_TAB = "online";
var PICK_TARGET = "theme";
var LIST_QUERY = "";
var ADD_UUID = "";
var ADD_NAME = "";
var ADD_REASON = "";

// build / buildBlacklist 时填进来的上下文
var T = null;
var SETTINGS_HOST = null;
var MK = null;
var API = null;
var L = null;
var CUR_VER = "";
var THEME = null;
var EMPH = null;
var GRAY = null;
var UPDATE_LBL = null;
var LIST_BODY = null;
var IN_CARD = false;
var COLOR_CACHE = {};

// ---------------------------------------------------------------- 基础工具

function nil(v){
    if(v === null || v === undefined) return true;
    return false;
}

function txt(s){
    if(s === null || s === undefined) return "";
    return String(s);
}

function TSTR(key, fallback, a0, a1, a2, a3){
    if(!nil(L) && typeof L.tr === "function"){
        if(arguments.length <= 2) return L.tr(key, fallback);
        return L.tr(key, fallback, a0, a1, a2, a3);
    }
    if(!nil(API) && typeof API.tr === "function"){
        if(arguments.length <= 2) return API.tr(key, fallback);
        return API.tr(key, fallback, a0, a1, a2, a3);
    }
    return txt(fallback);
}

function contentW(){
    return IN_CARD ? CARD_INNER_W : ROW_W;
}

// CJK 字符判定（汉字 / 中日韩标点 / 全角标点）
function isCjkChar(ch){
    if(ch === null || ch === undefined || ch === "") return false;
    var c = ch.charCodeAt(0);
    if(c >= 0x2E80 && c <= 0x9FFF) return true;
    if(c >= 0xF900 && c <= 0xFAFF) return true;
    if(c >= 0xFE30 && c <= 0xFE4F) return true;
    if(c >= 0xFF00 && c <= 0xFF65) return true;
    return false;
}

// 去掉紧贴中文的半角空格，让 Arc 按面板宽度自然换行
function cjkTighten(s){
    var st = txt(s);
    var out = "";
    for(var i = 0; i < st.length; i++){
        var ch = st.charAt(i);
        if(ch === " "){
            var prev = i > 0 ? st.charAt(i - 1) : "";
            var next = i + 1 < st.length ? st.charAt(i + 1) : "";
            if(isCjkChar(prev) || isCjkChar(next)) continue;
        }
        out += ch;
    }
    return out;
}

function truthy(v){
    if(v === true) return true;
    if(v === false || nil(v)) return false;
    var s = txt(v);
    return s === "true" || s === "1";
}

function notice(text){
    try { API.notice(txt(text)); } catch(e){ }
}

function act(fn, what){
    var tag = txt(what);
    return function(){
        try { return fn.apply(null, arguments); }
        catch(e){ notice(TSTR("gtb.ui.actionFail", "{0}失败：{1}", tag, e)); }
    };
}

function arrIndex(arr, v){
    if(nil(arr)) return -1;
    for(var i = 0; i < arr.length; i++){
        if(arr[i] === v) return i;
    }
    return -1;
}

function arrHas(arr, v){
    return arrIndex(arr, v) >= 0;
}

// ---------------------------------------------------------------- 颜色

function themeColor(){
    if(THEME === null){
        try { THEME = API.theme(); } catch(e){ THEME = null; }
    }
    return THEME;
}

function emphColor(){
    if(EMPH === null){
        try { EMPH = API.emph(); } catch(e){ EMPH = null; }
    }
    return EMPH;
}

function grayColor(){
    if(GRAY === null){
        try { GRAY = Packages.mindustry.graphics.Pal.gray; } catch(e){ GRAY = null; }
    }
    return GRAY;
}

function hex6(v){
    if(nil(v)) return null;
    var raw = txt(v), s = "", i, c, lc;
    for(i = 0; i < raw.length; i++){
        c = raw.charAt(i);
        if(c === "#" || c === " ") continue;
        s = s + c;
    }
    if(s.length !== 6) return null;
    for(i = 0; i < 6; i++){
        lc = s.charAt(i).toLowerCase();
        if(!((lc >= "0" && lc <= "9") || (lc >= "a" && lc <= "f"))) return null;
    }
    return s.toLowerCase();
}

function colorOf(h){
    var hex = hex6(h);
    if(hex === null) return null;
    var hit = COLOR_CACHE[hex];
    if(hit !== null && hit !== undefined) return hit;
    try {
        var c = Packages.arc.graphics.Color.valueOf(hex);
        COLOR_CACHE[hex] = c;
        return c;
    } catch(e){
        return null;
    }
}

function cellColor(cell, color){
    if(nil(cell) || nil(color)) return;
    try { cell.color(color); } catch(e){ }
}

function actorColor(el, color){
    if(nil(el) || nil(color)) return;
    try { el.setColor(color); } catch(e){ }
}

function cellScale(cell, scale){
    if(nil(cell)) return;
    try {
        var el = cell.get();
        if(!nil(el)) el.setFontScale(scale);
    } catch(e){ }
}

function tipOn(el, text){
    if(nil(el)) return false;
    try {
        if(typeof el.addListener !== "function") return false;
        if(nil(Packages.arc.Core.scene)) return false;
        var tip = Packages.arc.scene.ui.Tooltip.Tooltips.getInstance().create(txt(text));
        try { tip.setInstant(true); } catch(e1){ }
        el.addListener(tip);
        return true;
    } catch(e){
        return false;
    }
}

// ---------------------------------------------------------------- 行 / 卡片 / 分页

function makeTable(){
    var tbl = null;
    try { tbl = MK(); } catch(e){ tbl = null; }
    if(nil(tbl)){
        try { tbl = new Packages.arc.scene.ui.layout.Table(); } catch(e2){ return null; }
    }
    return tbl;
}

function newRow(){
    var row = makeTable();
    if(nil(row)) return null;
    try { row.margin(4); } catch(e3){ }
    try { row.left(); } catch(e4){ }
    return row;
}

function addRow(row){
    if(nil(row) || nil(T)) return;
    try {
        var cell = T.add(row);
        try { cell.width(contentW()); } catch(e1){ }
        try { cell.left(); } catch(e2){ }
        try { cell.padTop(3); } catch(e3){ }
        try { cell.row(); } catch(e4){ }
    } catch(e){ }
}

function sectionHeader(title, tip){
    if(nil(T)) return;
    var w = contentW();
    if(!nil(tip) && txt(tip) !== ""){
        var hrow = makeTable();
        if(!nil(hrow)){
            try {
                var hc = hrow.add(txt(title));
                cellColor(hc, themeColor());
                cellScale(hc, 1.04);
                try { hc.left(); } catch(e1){ }
            } catch(e2){ }
            infoIcon(hrow, tip);
            try {
                var hcell = T.add(hrow);
                try { hcell.width(w); } catch(e3){ }
                try { hcell.left(); } catch(e4){ }
                try { hcell.padTop(2); hcell.padBottom(2); } catch(e5){ }
                try { hcell.row(); } catch(e6){ }
            } catch(e7){ }
        }
    } else {
        var cell = null;
        try { cell = T.add(txt(title)); } catch(e){ return; }
        cellColor(cell, themeColor());
        cellScale(cell, 1.04);
        try { cell.width(w); } catch(e1){ }
        try { cell.left(); } catch(e2){ }
        try { cell.padTop(2); cell.padBottom(2); } catch(e3){ }
        try { cell.row(); } catch(e4){ }
    }
    var made = false;
    try {
        var d = Packages.arc.Core.atlas.find("white");
        if(!nil(d)){
            var ic = T.image(d);
            try { ic.growX(); ic.height(2); } catch(e5){ }
            try { ic.padTop(2); ic.padBottom(5); } catch(e6){ }
            cellColor(ic, themeColor());
            try { ic.row(); } catch(e7){ }
            made = true;
        }
    } catch(e8){
        made = false;
    }
    if(!made){
        try { T.row(); } catch(e9){ }
    }
}

function card(title, fillFn, tip){
    if(nil(T)) return;
    var box = makeTable();
    if(nil(box)){
        if(txt(title) !== "") sectionHeader(title, tip);
        fillFn(T);
        return;
    }
    try { box.background(Packages.mindustry.gen.Tex.button); }
    catch(eBg){
        try { box.background(Packages.mindustry.ui.Styles.black3); } catch(eBg2){ }
    }
    try { box.margin(10); } catch(e1){ }
    try { box.left(); } catch(e2){ }
    try { box.defaults().left(); } catch(e3){ }

    var prevT = T;
    var prevCard = IN_CARD;
    T = box;
    IN_CARD = true;
    try {
        if(txt(title) !== "") sectionHeader(title, tip);
        fillFn(box);
    } finally {
        T = prevT;
        IN_CARD = prevCard;
    }

    try {
        var cc = T.add(box);
        try { cc.width(ROW_W); } catch(e4){ }
        try { cc.left(); } catch(e5){ }
        try { cc.padTop(6); cc.padBottom(2); } catch(e6){ }
        try { cc.row(); } catch(e7){ }
    } catch(e8){ }
}

function subLine(text){
    if(nil(T)) return;
    try {
        var cell = T.labelWrap(cjkTighten(text));
        try { cell.width(contentW() - 16); } catch(e1){ }
        try { cell.left(); cell.padLeft(14); cell.padTop(1); cell.padBottom(2); } catch(e2){ }
        cellColor(cell, grayColor());
        cellScale(cell, 0.85);
        try { cell.row(); } catch(e3){ }
    } catch(e){ }
}

function descLine(text){
    if(nil(T)) return;
    try {
        var cell = T.labelWrap(cjkTighten(text));
        try { cell.width(contentW()); } catch(e1){ }
        try { cell.left(); cell.padTop(3); cell.padBottom(2); } catch(e2){ }
        cellColor(cell, grayColor());
        cellScale(cell, 0.9);
        try { cell.row(); } catch(e3){ }
    } catch(e){ }
}

function infoIcon(row, text){
    if(nil(row)) return;
    try {
        var cell = row.image(Packages.mindustry.gen.Icon.infoCircle);
        try { cell.size(18); } catch(e1){ }
        try { cell.padLeft(6); cell.padRight(6); } catch(e2){ }
        try { cell.expandX(); cell.right(); } catch(e3){ }
        cellColor(cell, emphColor());
        var el = null;
        try { el = cell.get(); } catch(e4){ el = null; }
        if(!nil(el)) tipOn(el, text);
    } catch(e){ }
}

function fmtIcon(s){
    if(!nil(API) && typeof API.formatIcons === "function"){
        try { return API.formatIcons(s); } catch(e){ }
    }
    return txt(s);
}

function tabBar(items, curCode, onSelect){
    var row = newRow();
    if(nil(row)) return;
    var btnW = Math.floor((ROW_W - 12 - (items.length - 1) * 6) / items.length);
    for(var i = 0; i < items.length; i++){
        (function(code, label){
            var sel = (txt(curCode) === code);
            var made = false;
            try {
                var cell = row.button(txt(label), act(function(){
                    onSelect(code);
                }, label));
                try { cell.width(btnW); cell.height(38); } catch(e1){ }
                if(i + 1 < items.length){
                    try { cell.padRight(6); } catch(e2){ }
                }
                try {
                    var btn = cell.get();
                    if(!nil(btn) && typeof btn.getLabel === "function"){
                        var lbl = btn.getLabel();
                        if(!nil(lbl)){
                            try { lbl.setFontScale(0.9); } catch(eS){ }
                            try { lbl.setWrap(false); } catch(eW){ }
                            if(sel) actorColor(lbl, emphColor());
                        }
                    }
                } catch(eB){ }
                if(sel) cellColor(cell, emphColor());
                made = true;
            } catch(e3){ }
            if(!made){
                try { row.add(txt(label)).padRight(6); } catch(e4){ }
            }
        })(items[i][0], items[i][1]);
    }
    addRow(row);
}

// ---------------------------------------------------------------- 读写设置

function save(key, value, what){
    try {
        API.set(key, value);
        try { API.changed(); } catch(e1){ }
        return true;
    } catch(e){
        notice(TSTR("gtb.ui.actionFail", "{0}失败：{1}", txt(what), e));
        return false;
    }
}

function rebuild(){
    try { API.rebuild(SETTINGS_HOST); } catch(e){ notice(TSTR("gtb.ui.actionFail", "{0}失败：{1}", "rebuild", e)); }
}

function cfg(){
    try {
        var c = API.cfg();
        if(!nil(c)) return c;
    } catch(e){ }
    return {};
}

function status(){
    try {
        var s = API.status();
        if(!nil(s)) return s;
    } catch(e){ }
    return {};
}

function checkRow(label, on, key, expl, tip, rebuildAfter){
    var row = newRow();
    if(nil(row)) return null;
    var got = null;
    try {
        var cell = row.check(txt(label), on === true, act(function(b){
            save(key, truthy(b), label);
            if(rebuildAfter === true) rebuild();
        }, label));
        try { cell.left(); } catch(e1){ }
        try { got = cell.get(); } catch(e2){ got = null; }
    } catch(e){
        notice(TSTR("gtb.ui.createFail", "界面创建失败（{0}）：{1}", txt(label), e));
    }
    if(!nil(tip) && txt(tip) !== "") infoIcon(row, tip);
    addRow(row);
    if(!nil(expl) && txt(expl) !== "") subLine(expl);
    return got;
}

function addNumField(row, label, value, key, min, max, suffix, lw){
    if(nil(row)) return;
    try {
        var lab = row.add(txt(label));
        try { lab.width(lw); } catch(e1){ }
        try { lab.left(); } catch(e2){ }
        cellColor(lab, grayColor());
    } catch(e3){ }
    try {
        var fc = row.field(txt(value), act(function(s){
            var n = L.toInt(txt(s), 0);
            if(n < min || n > max) return;
            save(key, n, label);
        }, label));
        try { fc.width(74); } catch(e4){ }
        try { fc.left(); } catch(e5){ }
    } catch(e6){
        notice(TSTR("gtb.ui.createFail", "界面创建失败（{0}）：{1}", txt(label), e6));
    }
    if(!nil(suffix) && txt(suffix) !== ""){
        try {
            var sc = row.add(txt(suffix));
            try { sc.left(); sc.padLeft(4); sc.padRight(14); } catch(e7){ }
            cellColor(sc, grayColor());
        } catch(e8){ }
    }
}

function numRow(label, value, key, min, max, suffix){
    var row = newRow();
    if(nil(row)) return;
    addNumField(row, label, value, key, min, max, suffix, LABEL_W);
    addRow(row);
}

// ---------------------------------------------------------------- 0. 顶部状态卡片

function buildHeader(c, st){
    card("", function(){
        var row = newRow();
        if(!nil(row)){
            try {
                var tc = row.add("Grief to Ban");
                try { tc.left(); } catch(e1){ }
                cellScale(tc, 1.45);
                try { actorColor(tc.get(), themeColor()); } catch(e2){ }
            } catch(e3){ }
            try {
                var vc = row.add(" v" + CUR_VER);
                try { vc.left(); vc.padLeft(8); } catch(e4){ }
                cellColor(vc, grayColor());
            } catch(e5){ }
            var badge = c.enable === true
                ? " " + TSTR("gtb.status.on", "[green]● 运行中")
                : " " + TSTR("gtb.status.off", "[gray]○ 已暂停");
            try {
                var sc = row.add(badge);
                try { sc.left(); sc.padLeft(10); } catch(e6){ }
            } catch(e7){ }
            try { row.add().growX(); } catch(e8){ }
            try {
                var b = row.button(TSTR("gtb.btn.manageBlacklist", "管理黑名单"), act(function(){
                    API.openBlacklist();
                }, "openBlacklist"));
                try { b.width(126); b.height(34); } catch(e9){ }
                cellColor(b, emphColor());
            } catch(e10){ }
            addRow(row);
        }

        var pn = 0, bn = 0, wn = 0;
        try { pn = st.players ? L.toInt(st.players.length, 0) : 0; } catch(eP){ pn = 0; }
        try { bn = c.blacklist ? L.toInt(c.blacklist.length, 0) : 0; } catch(eB){ bn = 0; }
        try { wn = c.watch ? L.toInt(c.watch.length, 0) : 0; } catch(eW){ wn = 0; }
        var sum = TSTR("gtb.header.summary", "黑名单 {0} · 观察 {1} · 在线 {2}", bn, wn, pn);
        if(st.authority === false){
            if(c.enable === true && c.clientAntiGrief === true){
                sum += " · " + TSTR("gtb.header.clientOn", "[green]● 从机反熊");
            } else {
                sum += " · [gray]" + TSTR("gtb.header.readonly", "只读（连别人服）");
            }
        }
        descLine(sum);
    });
}

// ---------------------------------------------------------------- 分页 1：常规与语言

function buildGeneralTab(c, st){
    card(TSTR("gtb.card.basic", "基础控制"), function(){
        checkRow(TSTR("gtb.opt.enable", "启用 Grief to Ban"), c.enable === true, L.KEYS.enable, null, null, true);
        checkRow(TSTR("gtb.opt.exemptSelf", "规则放行自己"), c.exemptSelf === true, L.KEYS.exemptSelf);
        checkRow(TSTR("gtb.opt.vanillaBan", "同步写入原版封禁列表"), c.vanillaBan === true, L.KEYS.vanillaBan);
        var n = 0;
        try { n = L.toInt(st.vanillaBanN, 0); } catch(e){ n = 0; }
        if(n > 0) subLine(TSTR("gtb.opt.vanillaBanCount", "当前有 {0} 个黑名单玩家同时被游戏封禁，可在「管理黑名单」中逐个解除。", n));
        checkRow(TSTR("gtb.opt.votekick", "投票踢人期间将目标转为旁观"), c.votekick === true, L.KEYS.votekick);
    }, TSTR("gtb.card.basic.tip", "管理模组总开关、原版封禁联动（进服直接拒绝）\n以及投票踢人期间的临时旁观保护。"));

    card(TSTR("gtb.card.langs", "特定语言"), function(){
        checkRow(TSTR("gtb.opt.langMismatchNotice", "非房主语言玩家进服提示"), c.langMismatchNotice === true, L.KEYS.langMismatchNotice);
        var row = newRow();
        if(!nil(row)){
            var modes = [
                ["off", TSTR("gtb.lang.off", "关")],
                ["ban", TSTR("gtb.lang.ban", "直接拉黑")],
                ["watch", TSTR("gtb.lang.watch", "列为观察对象")]
            ];
            for(var i = 0; i < modes.length; i++){
                (function(code, label){
                    var sel = (txt(c.langMode) === code);
                    var made = false;
                    try {
                        var cell = row.button(txt(label), act(function(){
                            save(L.KEYS.langMode, code, label);
                            rebuild();
                        }, label));
                        try { cell.height(34); } catch(e1){ }
                        try { cell.padRight(6); } catch(e2){ }
                        if(sel){
                            cellColor(cell, emphColor());
                            try { actorColor(cell.get().getLabel(), emphColor()); } catch(eL){ }
                        }
                        made = true;
                    } catch(e3){ }
                    if(!made){
                        try { row.add(txt(label)).padRight(6); } catch(e4){ }
                    }
                })(modes[i][0], modes[i][1]);
            }
            addRow(row);
        }

        var sel = [];
        try { sel = L.parseLangs(c.langs); } catch(e0){ sel = []; }
        var perRow = 4;
        var chipW = 120;
        for(var idx = 0; idx < L.LANGS.length; idx += perRow){
            var crow = newRow();
            if(nil(crow)) break;
            for(var j = 0; j < perRow; j++){
                var k = idx + j;
                if(k >= L.LANGS.length) break;
                (function(code, label){
                    var on = arrHas(sel, code);
                    var text = txt(label);
                    var made = false;
                    try {
                        var cell = crow.button(text, act(function(){
                            var cur = [];
                            try { cur = L.parseLangs(cfg().langs); } catch(e1){ cur = []; }
                            var pos = arrIndex(cur, code);
                            if(pos >= 0) cur.splice(pos, 1);
                            else cur.push(code);
                            save(L.KEYS.langs, L.joinLangs(cur), label);
                            rebuild();
                        }, label));
                        try { cell.width(chipW); cell.height(30); } catch(e2){ }
                        try { cell.padRight(4); } catch(e3){ }
                        try {
                            var cbtn = cell.get();
                            if(!nil(cbtn) && typeof cbtn.getLabel === "function"){
                                var clbl = cbtn.getLabel();
                                if(!nil(clbl)){
                                    try { clbl.setFontScale(0.9); } catch(eS){ }
                                    try { clbl.setWrap(false); } catch(eW){ }
                                    if(on) actorColor(clbl, emphColor());
                                }
                            }
                        } catch(eB){ }
                        if(on) cellColor(cell, emphColor());
                        made = true;
                    } catch(e4){ }
                    if(!made){
                        try { crow.add(text).width(chipW).padRight(4); } catch(e5){ }
                    }
                })(L.LANGS[k][0], L.LANGS[k][1]);
            }
            addRow(crow);
        }

        var frow = newRow();
        var customLab = TSTR("gtb.lang.custom", "自定义");
        if(!nil(frow)){
            try {
                var lab = frow.add(customLab);
                try { lab.width(90); } catch(e1){ }
                try { lab.left(); } catch(e2){ }
                cellColor(lab, grayColor());
            } catch(e3){ }
            try {
                var fc = frow.field(txt(c.langs), act(function(s){
                    save(L.KEYS.langs, txt(s), customLab);
                }, customLab));
                try { fc.width(300); } catch(e4){ }
                try { fc.left(); } catch(e5){ }
            } catch(e6){
                notice(TSTR("gtb.ui.createFail", "界面创建失败（{0}）：{1}", customLab, e6));
            }
            addRow(frow);
        }
        subLine(TSTR("gtb.lang.hint", "逗号分隔（如 zh_cn,en），与上方选项双向同步。"));
    }, TSTR("gtb.card.langs.tip", "根据客户端语言代码自动识别外来骚扰号，\n可选择直接拉黑或仅列入观察名单重点盯防。\n观察模式下，仅观察名单内的玩家触发行为规则。"));
}

// ---------------------------------------------------------------- 分页 2：行为规则

function setBehavior(key, on){
    var bh = {};
    try { bh = L.parseBehaviors(L.dumpBehaviors(cfg().bh)); } catch(e0){ bh = L.parseBehaviors(null); }
    bh[key] = on === true;
    save(L.KEYS.bh, L.dumpBehaviors(bh), key);
}

function behaviorRow(c, key, label, expl, tip){
    var on = false;
    try { on = (c.bh && c.bh[key] === true); } catch(e0){ on = false; }
    var row = newRow();
    if(nil(row)) return;
    try {
        var cell = row.check(txt(label), on, act(function(b){
            setBehavior(key, truthy(b));
        }, label));
        try { cell.left(); } catch(e1){ }
    } catch(e){
        notice(TSTR("gtb.ui.createFail", "界面创建失败（{0}）：{1}", txt(label), e));
    }
    if(!nil(tip) && txt(tip) !== "") infoIcon(row, tip);
    addRow(row);
    if(!nil(expl) && txt(expl) !== "") subLine(expl);
}

function buildBehaviors(c){
    descLine(TSTR("gtb.behaviors.intro", "七项行为规则可独立开关；房主、管理员及无真人玩家的 AI 队伍自动豁免。"));

    var tipScript = TSTR("gtb.card.script.tip",
        "恶意脚本常在极短时间内批量修改物流元件、\n切换方块配置或清空处理器逻辑以破坏产线。\n按时间窗统计交互次数，达到警告阈值全服提醒，达到拉黑阈值直接拉黑。");
    card(TSTR("gtb.card.script", "反脚本"), function(){
        behaviorRow(c, "interact", TSTR("gtb.opt.interact", "反脚本（高频交互）"));
        var trow1 = newRow();
        if(!nil(trow1)){
            addNumField(trow1, TSTR("gtb.opt.warnTh", "警告阈值"), c.thInteractWarn, L.KEYS.thInteractWarn, 1, 500, TSTR("gtb.unit.times", "次"), 78);
            addNumField(trow1, TSTR("gtb.opt.banTh", "拉黑阈值"), c.thInteractCount, L.KEYS.thInteractCount, 3, 500, TSTR("gtb.unit.times", "次"), 78);
            addRow(trow1);
        }
        var trow2 = newRow();
        if(!nil(trow2)){
            addNumField(trow2, TSTR("gtb.opt.winSec", "窗口长度"), c.thInteractWindow, L.KEYS.thInteractWindow, 1, 120, TSTR("gtb.unit.sec", "秒"), 78);
            addRow(trow2);
        }
    }, tipScript);

    var tipVirus = TSTR("gtb.card.virus.tip",
        "病毒逻辑通常利用 ucontrol build ... @this 指令，\n让单位不断建造并复制自身处理器，实现病毒式增殖。\n触发后将立即清空逻辑代码并拉黑放置者。");
    card(TSTR("gtb.card.virus", "反病毒"), function(){
        behaviorRow(c, "virus", TSTR("gtb.opt.virus", "反病毒"));
    }, tipVirus);

    var tipBoom = TSTR("gtb.card.boom.tip",
        "破坏者常在核心或关键建筑旁建造钍反应堆，\n刻意断掉冷冻液并等其过热引爆，以此炸毁大片建筑。\n包含近核预警与过热停用拉黑两项防护（房主、管理员与 AI 队伍豁免）。");
    card(TSTR("gtb.card.boom", "反炸图"), function(){
        behaviorRow(c, "reactorNear", TSTR("gtb.opt.reactorNear", "钍堆离核心过近"));
        numRow(TSTR("gtb.opt.nearDist", "距离阈值"), c.thReactorNear, L.KEYS.thReactorNear, 1, 200, TSTR("gtb.unit.tiles", "格"));
        behaviorRow(c, "reactorBoom", TSTR("gtb.opt.reactorBoom", "企图引爆钍反"));
    }, tipBoom);

    var tipFire = TSTR("gtb.card.fire.tip",
        "将爆炸混合物送入火力或涡轮发电机后，发电机会持续受损并爆炸点火；\n试图将矿渣通入含有石油的液体储罐（液体容器 / 储液罐 / 强化液体容器 / 强化储液罐）同样会引发火灾。\n发现后立即拦截清空并拉黑责任人。");
    card(TSTR("gtb.card.fire", "反点火"), function(){
        behaviorRow(c, "blastGen", TSTR("gtb.opt.blastGen", "反点火"));
    }, tipFire);

    var tipAfk = TSTR("gtb.card.afk.tip",
        "长期附身占用核心战斗或建造单位却原地挂机不动，\n不仅浪费关键单位，还会阻碍队友接管。\n超过设定时间没有任何瞄准操作将被自动踢出。");
    card(TSTR("gtb.card.afk", "反尸位"), function(){
        behaviorRow(c, "afk", TSTR("gtb.opt.afk", "反尸位"));
        numRow(TSTR("gtb.opt.afkTh", "AFK 阈值"), c.afkMinutes, L.KEYS.afkMinutes, 1, 120, TSTR("gtb.unit.min", "分钟"));
    }, tipAfk);

    var tipBreak = TSTR("gtb.card.break.tip",
        "玩家进服后只要尚未进行正常建造/控单位等操控，就会持续监控（无时间窗限制）：\n第一个动作就拆除建筑或偷偷更改方块配置，立即拉黑并还原被拆建筑（含配置、物品与液体）。");
    card(TSTR("gtb.card.break", "反拆家"), function(){
        behaviorRow(c, "firstBreak", TSTR("gtb.opt.firstBreak", "反拆家"));
        checkRow(TSTR("gtb.opt.firstActionNotice", "汇报进服玩家首次操控"), c.firstActionNotice === true, L.KEYS.firstActionNotice);
    }, tipBreak);
}

// ---------------------------------------------------------------- 分页 3：维护与外观

function setUpdateText(s){
    var el = UPDATE_LBL;
    if(nil(el)) return;
    try { el.setText(txt(s)); } catch(e){ }
}

function updateText(res){
    if(nil(res)) return TSTR("gtb.update.fail", "检查失败：{0}", TSTR("gtb.update.noResult", "没有返回结果"));
    try {
        if(res.error !== null && res.error !== undefined && txt(res.error) !== ""){
            return TSTR("gtb.update.fail", "检查失败：{0}", txt(res.error));
        }
        if(res.ok === false) return TSTR("gtb.update.fail", "检查失败：{0}", TSTR("gtb.update.noResult", "没有返回结果"));
        var latest = txt(res.latest);
        if(latest === "" || !L.newerAvailable(CUR_VER, latest)) return TSTR("gtb.update.latest", "已是最新");
        var s = TSTR("gtb.update.found", "发现新版本 v{0}", latest);
        if(txt(res.url) !== "") s += " (" + txt(res.url) + ")";
        return s;
    } catch(e){
        return TSTR("gtb.update.fail", "检查失败：{0}", e);
    }
}

function makeSwatch(row){
    try {
        var d = Packages.arc.Core.atlas.find("white");
        if(nil(d)) return null;
        var cell = row.image(d);
        try { cell.width(24); cell.height(24); } catch(e1){ }
        try { cell.padRight(6); } catch(e2){ }
        var img = null;
        try { img = cell.get(); } catch(e3){ img = null; }
        return img;
    } catch(e){
        return null;
    }
}

function colorRow(label, key, curHex, defHint, expl){
    var row = newRow();
    if(nil(row)) return;
    var field = null;
    var swatch = null;

    try {
        var lc = row.add(txt(label));
        try { lc.width(86); lc.left(); } catch(e1){ }
        cellColor(lc, grayColor());
    } catch(e3){ }

    swatch = makeSwatch(row);
    var initColor = colorOf(curHex);
    if(nil(initColor)){
        if(key === L.KEYS.theme) initColor = themeColor();
        else initColor = emphColor();
    }
    try { if(!nil(swatch) && !nil(initColor)) swatch.setColor(initColor); } catch(e8){ }

    try {
        var pbtn = row.button(TSTR("gtb.btn.picker", "取色盘"), act(function(){
            var startHex = hex6(curHex);
            if(startHex === null) startHex = defHint;
            if(typeof API.pickColor === "function"){
                API.pickColor(startHex, function(pickedHex){
                    var h = hex6(pickedHex);
                    if(h === null) return;
                    save(key, h, label);
                    rebuild();
                });
            }
        }, label));
        try { pbtn.height(34); pbtn.padRight(6); } catch(eP){ }
    } catch(eP2){ }

    try {
        var fc = row.field(txt(curHex), act(function(v){
            var h = hex6(v);
            if(h === null) return;
            save(key, h, label);
            var cc = colorOf(h);
            try { if(!nil(swatch) && !nil(cc)) swatch.setColor(cc); } catch(e1){ }
        }, label));
        try { fc.width(88); fc.left(); } catch(e4){ }
        try { field = fc.get(); } catch(e6){ field = null; }
    } catch(e7){
        notice(TSTR("gtb.ui.createFail", "界面创建失败（{0}）：{1}", txt(label), e7));
    }

    try {
        var bc = row.button(TSTR("gtb.btn.default", "默认"), act(function(){
            save(key, "", label);
            try { if(!nil(field)) field.setText(""); } catch(e1){ }
            var dc = colorOf(defHint);
            try { if(!nil(swatch) && !nil(dc)) swatch.setColor(dc); } catch(e2){ }
            rebuild();
        }, label));
        try { bc.height(34); bc.padLeft(6); } catch(e3){ }
    } catch(e5){ }

    infoIcon(row, expl);
    addRow(row);
}

function buildAppearanceCard(c){
    card(TSTR("gtb.card.appearance", "外观"), function(){
        colorRow(TSTR("gtb.opt.theme", "主体色"), L.KEYS.theme, txt(c.theme), DEF_THEME,
            TSTR("gtb.opt.theme.tip", "标题、分隔线与选中项颜色（6 位十六进制，留空恢复默认）。"));
        colorRow(TSTR("gtb.opt.emph", "强调色"), L.KEYS.emph, txt(c.emph), DEF_EMPH,
            TSTR("gtb.opt.emph.tip", "小标题、提示图标与选中标记颜色（6 位十六进制，留空恢复默认）。"));

        // 原版色卡（目标切换 + 2x7 色块）
        var trow = newRow();
        if(!nil(trow)){
            try {
                var tl = trow.add(TSTR("gtb.appearance.swatches", "原版色卡"));
                try { tl.width(86); tl.left(); } catch(e1){ }
                cellColor(tl, grayColor());
            } catch(e2){ }
            var targets = [
                ["theme", TSTR("gtb.opt.theme", "主体色")],
                ["emph", TSTR("gtb.opt.emph", "强调色")]
            ];
            for(var ti = 0; ti < targets.length; ti++){
                (function(code, lab){
                    var sel = PICK_TARGET === code;
                    try {
                        var tb = trow.button(txt(lab), act(function(){
                            PICK_TARGET = code;
                            rebuild();
                        }, lab));
                        try { tb.height(30); tb.padRight(6); } catch(e3){ }
                        if(sel){
                            cellColor(tb, emphColor());
                            try { actorColor(tb.get().getLabel(), emphColor()); } catch(eL){ }
                        }
                    } catch(e4){ }
                })(targets[ti][0], targets[ti][1]);
            }
            addRow(trow);
        }

        var swatches = L.VANILLA_SWATCHES ? L.VANILLA_SWATCHES : [];
        var perS = 7;
        var swW = Math.floor((contentW() - 12 - (perS - 1) * 4) / perS);
        for(var si = 0; si < swatches.length; si += perS){
            var srow = newRow();
            if(nil(srow)) break;
            for(var sj = 0; sj < perS; sj++){
                var sk = si + sj;
                if(sk >= swatches.length) break;
                (function(entry){
                    var hex = entry[1];
                    var cname = TSTR(entry[2], entry[3]);
                    var curHex = PICK_TARGET === "emph" ? hex6(c.emph) : hex6(c.theme);
                    var active = curHex === hex;
                    var btxt = "[#" + hex + "]●[]";
                    try {
                        var scell = srow.button(btxt, act(function(){
                            var tkey = PICK_TARGET === "emph" ? L.KEYS.emph : L.KEYS.theme;
                            var tlab = PICK_TARGET === "emph" ? TSTR("gtb.opt.emph", "强调色") : TSTR("gtb.opt.theme", "主体色");
                            save(tkey, hex, tlab);
                            rebuild();
                        }, cname));
                        try { scell.width(swW); scell.height(32); } catch(e1){ }
                        if(sj + 1 < perS){
                            try { scell.padRight(4); } catch(e2){ }
                        }
                        if(active) cellColor(scell, emphColor());
                        var el = null;
                        try { el = scell.get(); } catch(e3){ el = null; }
                        if(!nil(el)) tipOn(el, cname + " (#" + hex + ")");
                    } catch(e4){ }
                })(swatches[sk]);
            }
            addRow(srow);
        }

        // 配色组合（4x2 预设，宽按钮防止名称溢出）
        var prowHdr = newRow();
        if(!nil(prowHdr)){
            try {
                var pl = prowHdr.add(TSTR("gtb.appearance.presets", "配色组合"));
                try { pl.left(); pl.padTop(4); } catch(e1){ }
                cellColor(pl, grayColor());
            } catch(e2){ }
            addRow(prowHdr);
        }

        var presets = L.COLOR_PRESETS ? L.COLOR_PRESETS : [];
        var perP = 2;
        var pW = Math.floor((contentW() - 12 - (perP - 1) * 6) / perP);
        for(var pi = 0; pi < presets.length; pi += perP){
            var prow = newRow();
            if(nil(prow)) break;
            for(var pj = 0; pj < perP; pj++){
                var pk = pi + pj;
                if(pk >= presets.length) break;
                (function(entry){
                    var th = entry[1];
                    var em = entry[2];
                    var pname = TSTR(entry[3], entry[4]);
                    var pTh = th === "" ? DEF_THEME : th;
                    var pEm = em === "" ? DEF_EMPH : em;
                    var curTh = txt(c.theme).toLowerCase();
                    var curEm = txt(c.emph).toLowerCase();
                    var active = curTh === th && curEm === em;
                    var label = "[#" + pTh + "]●[][#" + pEm + "]●[] " + pname;
                    try {
                        var pcell = prow.button(label, act(function(){
                            API.set(L.KEYS.theme, th);
                            API.set(L.KEYS.emph, em);
                            try { API.changed(); } catch(e0){ }
                            rebuild();
                        }, pname));
                        try { pcell.width(pW); pcell.height(34); } catch(e1){ }
                        if(pj + 1 < perP){
                            try { pcell.padRight(6); } catch(e2){ }
                        }
                        if(active) cellColor(pcell, emphColor());
                        var pel = null;
                        try { pel = pcell.get(); } catch(e3){ pel = null; }
                        if(!nil(pel)){
                            try {
                                if(typeof pel.getLabel === "function"){
                                    var plbl = pel.getLabel();
                                    if(!nil(plbl)){
                                        try { plbl.setFontScale(0.9); } catch(eS){ }
                                        try { plbl.setWrap(false); } catch(eW){ }
                                    }
                                }
                            } catch(eL){ }
                            tipOn(pel, pname + " (#" + pTh + " / #" + pEm + ")");
                        }
                    } catch(e4){ }
                })(presets[pk]);
            }
            addRow(prow);
        }
    }, TSTR("gtb.card.appearance.tip", "支持原版取色盘、原版色卡与配色组合，留空则恢复默认配色。"));
}

function buildMaintainTab(c){
    buildAppearanceCard(c);

    card(TSTR("gtb.card.maintain", "更新与诊断"), function(){
        var vrow = newRow();
        if(!nil(vrow)){
            try {
                var lab = vrow.add(TSTR("gtb.opt.curVer", "当前版本"));
                try { lab.width(LABEL_W); lab.left(); } catch(e1){ }
                cellColor(lab, grayColor());
            } catch(e3){ }
            try {
                var vc = vrow.add("v" + CUR_VER);
                try { vc.left(); vc.padLeft(6); } catch(e4){ }
                cellColor(vc, emphColor());
            } catch(e5){ }
            addRow(vrow);
        }

        checkRow(TSTR("gtb.opt.autoUpdate", "启动时自动检查更新"), c.updateCheck === true, L.KEYS.updateCheck);

        var urow = newRow();
        var chkLab = TSTR("gtb.btn.checkUpdate", "检查更新");
        if(!nil(urow)){
            var made = false;
            try {
                var btn = urow.button(chkLab, act(function(){
                    setUpdateText(TSTR("gtb.update.checking", "检查中…"));
                    API.checkUpdate(function(res){
                        try { setUpdateText(updateText(res)); }
                        catch(e){ notice(TSTR("gtb.ui.actionFail", "{0}失败：{1}", chkLab, e)); }
                    });
                }, chkLab));
                try { btn.height(34); btn.padRight(8); } catch(e1){ }
                made = true;
            } catch(e3){
                notice(TSTR("gtb.ui.createFail", "界面创建失败（{0}）：{1}", chkLab, e3));
            }
            if(!made){
                try { urow.add("[gray]" + chkLab).padRight(8); } catch(e4){ }
            }
            var lc = null;
            try { lc = urow.labelWrap(TSTR("gtb.update.unchecked", "未检查")); } catch(e5){ lc = null; }
            if(!nil(lc)){
                try { lc.width(contentW() - 140); lc.left(); } catch(e6){ }
                cellColor(lc, grayColor());
                try { UPDATE_LBL = lc.get(); } catch(e8){ UPDATE_LBL = null; }
            }
            addRow(urow);
        }

        var rrow = newRow();
        var repoLab = TSTR("gtb.opt.repo", "仓库地址");
        if(!nil(rrow)){
            try {
                var rl = rrow.add(repoLab);
                try { rl.width(LABEL_W); rl.left(); } catch(e1){ }
                cellColor(rl, grayColor());
            } catch(e3){ }
            try {
                var fc = rrow.field(txt(c.repo), act(function(s){
                    save(L.KEYS.repo, txt(s), repoLab);
                }, repoLab));
                try { fc.width(300); fc.left(); } catch(e4){ }
            } catch(e6){
                notice(TSTR("gtb.ui.createFail", "界面创建失败（{0}）：{1}", repoLab, e6));
            }
            addRow(rrow);
        }

        var drow = newRow();
        if(!nil(drow)){
            var dLab = TSTR("gtb.btn.diag", "诊断信息");
            var wLab = TSTR("gtb.btn.testWrite", "写入自检");
            var vLab = TSTR("gtb.btn.viewLog", "查看日志");
            var cLab = TSTR("gtb.btn.clearLog", "清空日志");
            try {
                var b1 = drow.button(dLab, act(function(){
                    notice(API.diag());
                }, dLab));
                try { b1.height(34); b1.padRight(8); } catch(e1){ }
            } catch(e2){ notice(TSTR("gtb.ui.createFail", "界面创建失败（{0}）：{1}", dLab, e2)); }
            try {
                var b2 = drow.button(wLab, act(function(){
                    notice(API.testWrite());
                }, wLab));
                try { b2.height(34); b2.padRight(8); } catch(e3){ }
            } catch(e4){ }
            try {
                var b3 = drow.button(vLab, act(function(){
                    var lt = API.logText();
                    if(txt(lt) === "") notice(TSTR("gtb.log.empty", "日志为空。"));
                    else notice(lt);
                }, vLab));
                try { b3.height(34); b3.padRight(8); } catch(e5){ }
            } catch(e6){ }
            try {
                var b4 = drow.button(cLab, act(function(){
                    notice(API.clearLog());
                }, cLab));
                try { b4.height(34); } catch(e7){ }
            } catch(e8){ }
            addRow(drow);
        }
    }, TSTR("gtb.card.maintain.tip", "检查 GitHub 最新版本，或查看模组运行诊断与日志。"));
}

// ---------------------------------------------------------------- 专用黑名单管理页

function teamText(v){
    if(nil(v)) return "-";
    var s = txt(v);
    if(s === "" || s === "null") return "-";
    return s;
}

function listPlayerRow(p, conf, st){
    var row = newRow();
    if(nil(row) || nil(p)) return;
    var uuid = txt(p.uuid);
    var inBl = false;
    var inWatch = false;
    try { inBl = (L.findIndex(conf.blacklist, uuid) >= 0); } catch(e0){ inBl = false; }
    try { inWatch = (L.findIndex(conf.watch, uuid) >= 0); } catch(eW){ inWatch = false; }

    var line = "";
    try {
        if(p.host === true) line += TSTR("gtb.badge.host", "[accent]房主[] ");
        else if(p.admin === true) line += TSTR("gtb.badge.admin", "[accent]管理员[] ");
        line += "[white]" + L.safeName(p.name) + "[]";
        line += " [gray](" + L.shortId(uuid) + ") · " + L.langLabel(p.locale) + " · " + TSTR("gtb.list.team", "队伍 {0}", teamText(p.team));
    } catch(e1){
        line = txt(p.name);
    }

    var trusted = (p.trusted === true) || (p.host === true) || (p.admin === true);
    var canTeam = !nil(st) && ((st.authority === true) || (st.localAdmin === true && (p.admin !== true || p.self === true)));
    var lw = trusted
        ? (canTeam ? (contentW() - 216) : (contentW() - 140))
        : (canTeam ? (contentW() - 294) : (contentW() - 220));

    function addTeamBtn(){
        if(!canTeam || typeof API.openTeamPicker !== "function") return;
        var tLab = TSTR("gtb.btn.switchTeam", "切队");
        try {
            var tc = row.button(tLab, act(function(){
                API.openTeamPicker(p.id, uuid, p.name);
            }, tLab));
            try { tc.width(68); tc.height(32); tc.padLeft(6); } catch(eT1){ }
        } catch(eT2){ }
    }

    var lc = null;
    try { lc = row.labelWrap(line); } catch(e2){ lc = null; }
    if(!nil(lc)){
        try { lc.width(lw); lc.left(); } catch(e3){ }
    } else {
        try { row.add(line).left(); } catch(e5){ }
    }

    if(trusted){
        try {
            var tc = row.add(TSTR("gtb.badge.trusted", "[green]受信任（豁免）"));
            try { tc.right(); tc.padLeft(6); } catch(e6){ }
        } catch(e7){ }
        addTeamBtn();
        addRow(row);
        return;
    }

    if(inWatch){
        var unwLab = TSTR("gtb.btn.unwatch", "移出观察");
        try {
            var wrc = row.button(unwLab, act(function(){
                API.removeWatch(uuid);
                rebuild();
            }, unwLab));
            try { wrc.width(88); wrc.height(32); wrc.padLeft(6); } catch(e8){ }
        } catch(e9){ }
    } else {
        var wLab = TSTR("gtb.btn.watch", "观察");
        try {
            var wc = row.button(wLab, act(function(){
                API.addWatch(uuid, p.name);
                rebuild();
            }, wLab));
            try { wc.width(74); wc.height(32); wc.padLeft(6); } catch(e10){ }
        } catch(e11){ }
    }

    var manReason = TSTR("gtb.reason.manual", MANUAL_REASON);
    if(inBl){
        var unbLab = TSTR("gtb.btn.unban", "移出黑名单");
        try {
            var bc = row.button(unbLab, act(function(){
                API.removeBlacklist(uuid);
                rebuild();
            }, unbLab));
            try { bc.width(116); bc.height(32); bc.padLeft(6); } catch(e12){ }
        } catch(e13){ }
    } else {
        var bLab = TSTR("gtb.btn.ban", "拉黑");
        try {
            var cc = row.button(bLab, act(function(){
                API.addBlacklist(uuid, p.name, manReason);
                rebuild();
            }, bLab));
            try { cc.width(74); cc.height(32); cc.padLeft(6); } catch(e14){ }
        } catch(e15){ }
    }
    addTeamBtn();
    addRow(row);
}

function listWatchRow(e){
    var row = newRow();
    if(nil(row) || nil(e)) return;
    var uuid = txt(e.uuid);
    var line = "";
    try { line = L.watchLine(e); } catch(e0){ line = uuid; }
    var lc = null;
    try { lc = row.labelWrap(line); } catch(e1){ lc = null; }
    if(!nil(lc)){
        try { lc.width(contentW() - 190); lc.left(); } catch(e2){ }
    } else {
        try { row.add(line).left(); } catch(e4){ }
    }
    var banLab = TSTR("gtb.btn.ban", "拉黑");
    var remLab = TSTR("gtb.btn.remove", "移出");
    var manReason = TSTR("gtb.reason.manual", MANUAL_REASON);
    try {
        var b1 = row.button(banLab, act(function(){
            API.addBlacklist(uuid, e.name, manReason);
            API.removeWatch(uuid);
            rebuild();
        }, banLab));
        try { b1.width(74); b1.height(32); b1.padLeft(6); } catch(e5){ }
    } catch(e6){ }
    try {
        var b2 = row.button(remLab, act(function(){
            API.removeWatch(uuid);
            rebuild();
        }, remLab));
        try { b2.width(74); b2.height(32); b2.padLeft(6); } catch(e7){ }
    } catch(e8){ }
    addRow(row);
}

function listBlacklistRow(e, st){
    var row = newRow();
    if(nil(row) || nil(e)) return;
    var uuid = txt(e.uuid);
    var trimmed = L.trimStr(uuid);
    var hasVan = false;
    try {
        if(st.vanillaBanned && st.vanillaBanned[trimmed] === true) hasVan = true;
        else if(L.toInt(st.vanillaBanN, 0) > 0) hasVan = true;
    } catch(eV){ hasVan = false; }

    var line = "";
    try { line = L.entryLine(e); } catch(e0){ line = uuid; }
    var lw = hasVan ? (contentW() - 240) : (contentW() - 105);
    var lc = null;
    try { lc = row.labelWrap(line); } catch(e1){ lc = null; }
    if(!nil(lc)){
        try { lc.width(lw); lc.left(); } catch(e2){ }
    } else {
        try { row.add(line).left(); } catch(e4){ }
    }
    var remLab = TSTR("gtb.btn.remove", "移出");
    try {
        var bc = row.button(remLab, act(function(){
            API.removeBlacklist(uuid);
            rebuild();
        }, remLab));
        try { bc.width(78); bc.height(32); bc.padLeft(6); } catch(e5){ }
    } catch(e6){ }
    if(hasVan){
        var unvLab = TSTR("gtb.btn.unbanVanilla", "解除游戏封禁");
        try {
            var uc = row.button(unvLab, act(function(){
                API.unbanVanilla(uuid);
                rebuild();
            }, unvLab));
            try { uc.width(120); uc.height(32); uc.padLeft(6); } catch(e7){ }
        } catch(e8){ }
    }
    addRow(row);
}

function renderManualAddCard(){
    var defReason = TSTR("gtb.reason.manual", MANUAL_REASON);
    if(ADD_REASON === "") ADD_REASON = defReason;
    card(TSTR("gtb.card.manualAdd", "手动添加黑名单"), function(){
        var row1 = newRow();
        if(!nil(row1)){
            try {
                var ul = row1.add(TSTR("gtb.field.uid", "UID"));
                try { ul.width(46); ul.left(); } catch(e1){ }
                cellColor(ul, grayColor());
            } catch(e2){ }
            try {
                var uf = row1.field(txt(ADD_UUID), act(function(s){
                    ADD_UUID = txt(s);
                }, "UID"));
                try { uf.width(210); uf.left(); uf.padRight(8); } catch(e3){ }
            } catch(e4){ }
            try {
                var nl = row1.add(TSTR("gtb.field.alias", "备注名"));
                try { nl.width(56); nl.left(); } catch(e5){ }
                cellColor(nl, grayColor());
            } catch(e6){ }
            try {
                var nf = row1.field(txt(ADD_NAME), act(function(s){
                    ADD_NAME = txt(s);
                }, "Name"));
                try { nf.width(160); nf.left(); } catch(e7){ }
            } catch(e8){ }
            addRow(row1);
        }

        var row2 = newRow();
        var banLab = TSTR("gtb.btn.ban", "拉黑");
        if(!nil(row2)){
            try {
                var rl = row2.add(TSTR("gtb.field.reason", "原因"));
                try { rl.width(46); rl.left(); } catch(e1){ }
                cellColor(rl, grayColor());
            } catch(e2){ }
            try {
                var rf = row2.field(txt(ADD_REASON), act(function(s){
                    ADD_REASON = txt(s);
                }, "Reason"));
                try { rf.width(340); rf.left(); rf.padRight(8); } catch(e3){ }
            } catch(e4){ }
            try {
                var ab = row2.button(banLab, act(function(){
                    var uid = L.trimStr(ADD_UUID);
                    if(uid === ""){
                        notice(TSTR("gtb.err.needUid", "请输入要拉黑的玩家 UID。"));
                        return;
                    }
                    var nm = L.trimStr(ADD_NAME);
                    var rsn = L.trimStr(ADD_REASON);
                    var okAdd = API.addBlacklist(uid, nm === "" ? uid : nm, rsn === "" ? defReason : rsn);
                    if(okAdd !== false){
                        ADD_UUID = "";
                        ADD_NAME = "";
                        ADD_REASON = defReason;
                    }
                }, banLab));
                try { ab.width(96); ab.height(34); } catch(e5){ }
                cellColor(ab, emphColor());
            } catch(e6){ }
            addRow(row2);
        }
    });
}

function renderListBody(){
    if(nil(LIST_BODY)) return;
    try { LIST_BODY.clearChildren(); } catch(e){ }
    var prevT = T;
    var prevCard = IN_CARD;
    T = LIST_BODY;
    IN_CARD = false;
    try {
        var c = cfg();
        var st = status();
        var q = L.trimStr(LIST_QUERY);

        if(LIST_TAB === "online"){
            var players = st.players ? st.players : [];
            var shown = 0;
            for(var i = 0; i < players.length; i++){
                if(!L.matchesPlayerQuery(players[i], q)) continue;
                listPlayerRow(players[i], c, st);
                shown++;
            }
            if(players.length === 0) subLine(TSTR("gtb.empty.online", "当前没有在线玩家。"));
            else if(shown === 0) subLine(TSTR("gtb.empty.onlineMatch", "没有匹配「{0}」的在线玩家。", q));
        } else if(LIST_TAB === "blacklist"){
            renderManualAddCard();
            var bl = c.blacklist ? c.blacklist : [];
            var shownBl = 0;
            for(var j = 0; j < bl.length; j++){
                if(!L.matchesPlayerQuery(bl[j], q)) continue;
                listBlacklistRow(bl[j], st);
                shownBl++;
            }
            if(bl.length === 0) subLine(TSTR("gtb.empty.blacklist", "黑名单为空。"));
            else if(shownBl === 0) subLine(TSTR("gtb.empty.blacklistMatch", "没有匹配「{0}」的黑名单记录。", q));
        } else {
            var wl = c.watch ? c.watch : [];
            var shownWl = 0;
            for(var k = 0; k < wl.length; k++){
                if(!L.matchesPlayerQuery(wl[k], q)) continue;
                listWatchRow(wl[k]);
                shownWl++;
            }
            if(wl.length === 0) subLine(TSTR("gtb.empty.watch", "观察名单为空。"));
            else if(shownWl === 0) subLine(TSTR("gtb.empty.watchMatch", "没有匹配「{0}」的观察名单记录。", q));
        }
    } finally {
        T = prevT;
        IN_CARD = prevCard;
    }
}

function buildBlacklist(t, mk, api){
    if(nil(t)) return;
    try { t.clearChildren(); } catch(eClr){ }
    var hostT = t;
    T = t;
    MK = mk;
    API = api;
    THEME = null;
    EMPH = null;
    GRAY = null;
    LIST_BODY = null;
    IN_CARD = false;
    COLOR_CACHE = {};

    try { L = api.lib; } catch(eLib){ L = null; }
    if(nil(L)){
        try { t.add("[scarlet]" + TSTR("gtb.err.noLib", "gtb-lib.js 未加载，界面不可用。")).left().row(); } catch(eTip){ }
        return;
    }

    var st = status();
    var c = cfg();
    try { t.defaults().pad(3).left(); } catch(e2){ }

    // 顶栏
    var top = newRow();
    if(!nil(top)){
        try {
            var tc = top.add(TSTR("gtb.dialog.blacklist", "GTB 黑名单管理"));
            try { tc.left(); } catch(e3){ }
            cellScale(tc, 1.35);
            try { actorColor(tc.get(), themeColor()); } catch(e4){ }
        } catch(e5){ }
        if(st.authority === false){
            try { top.add(" [gray]" + TSTR("gtb.header.readonly", "只读（连别人服）")).padLeft(8); } catch(e6){ }
        }
        try { top.add().growX(); } catch(e7){ }
        var refLab = TSTR("gtb.btn.refresh", "刷新");
        try {
            var rb = top.button(refLab, act(function(){
                buildBlacklist(hostT, mk, api);
            }, refLab));
            try { rb.width(86); rb.height(34); } catch(e8){ }
        } catch(e9){ }
        addRow(top);
    }

    // 搜索框（只重绘 LIST_BODY，不重建本输入框）
    var srow = newRow();
    var sLab = TSTR("gtb.list.search", "搜索");
    if(!nil(srow)){
        try {
            var slab = srow.add(sLab);
            try { slab.width(52); slab.left(); } catch(e10){ }
            cellColor(slab, grayColor());
        } catch(e11){ }
        try {
            var sf = srow.field(txt(LIST_QUERY), act(function(s){
                LIST_QUERY = txt(s);
                renderListBody();
            }, sLab));
            try { sf.width(ROW_W - 76); sf.left(); } catch(e12){ }
        } catch(e13){ }
        addRow(srow);
    }

    var pn = 0, bn = 0, wn = 0;
    try { pn = st.players ? L.toInt(st.players.length, 0) : 0; } catch(eP){ pn = 0; }
    try { bn = c.blacklist ? L.toInt(c.blacklist.length, 0) : 0; } catch(eB){ bn = 0; }
    try { wn = c.watch ? L.toInt(c.watch.length, 0) : 0; } catch(eW){ wn = 0; }

    tabBar([
        ["online", TSTR("gtb.list.tab.online", "在线玩家 ({0})", pn)],
        ["blacklist", TSTR("gtb.list.tab.blacklist", "黑名单 ({0})", bn)],
        ["watch", TSTR("gtb.list.tab.watch", "观察名单 ({0})", wn)]
    ], LIST_TAB, function(code){
        LIST_TAB = code;
        buildBlacklist(hostT, mk, api);
    });

    LIST_BODY = makeTable();
    if(!nil(LIST_BODY)){
        try { LIST_BODY.defaults().left(); } catch(e14){ }
        try {
            var bc = T.add(LIST_BODY);
            try { bc.width(ROW_W); bc.left(); bc.padTop(4); bc.row(); } catch(e15){ }
        } catch(e16){ }
        renderListBody();
    }
}

// ---------------------------------------------------------------- 分页 4：从机反熊

function buildClientTab(c, st){
    var cmds = [];
    try { cmds = L.parseStringArray(L.dumpStringArray(c.clientCmds), L.DEFAULTS.clientCmds); }
    catch(e0){ cmds = []; }

    function saveCmds(arr){
        return save(L.KEYS.clientCmds, L.dumpStringArray(arr), "clientCmds");
    }

    card(TSTR("gtb.card.client", "从机反熊"), function(){
        checkRow(TSTR("gtb.opt.clientAntiGrief", "启用从机反熊"), c.clientAntiGrief === true, L.KEYS.clientAntiGrief, null, null, true);
        checkRow(TSTR("gtb.opt.clientAutoVoteYes", "已有投票时自动 /vote y 同意"), c.clientAutoVoteYes === true, L.KEYS.clientAutoVoteYes);
        checkRow(TSTR("gtb.opt.clientTeleportBreak", "瞬移拆除危险建筑（钍反 / 涡轮 / 火电）"), c.clientTeleportBreak === true, L.KEYS.clientTeleportBreak);
        numRow(TSTR("gtb.opt.clientCooldown", "触发冷却"), c.clientCooldown, L.KEYS.clientCooldown, 5, 300, TSTR("gtb.unit.sec", "秒"));
        if(!nil(st) && st.authority === false && st.localAdmin === true){
            subLine(TSTR("gtb.client.adminReady", "[green]当前拥有服务器管理员权限，触发规则时可直接切换目标队伍。"));
        }
    }, TSTR("gtb.card.client.tip", "作为从机联机时只读复用上方行为规则：\n检测到同队非管理员玩家触发规则后，\n自动按顺序发送定位提示与投票踢出命令。"));

    card(TSTR("gtb.card.clientCmds", "自动发送命令 / 消息"), function(){
        if(cmds.length === 0){
            subLine(TSTR("gtb.client.emptyCmds", "当前没有配置任何命令，点击下方按钮添加。"));
        } else {
            for(var i = 0; i < cmds.length; i++){
                (function(idx){
                    var crow = newRow();
                    if(nil(crow)) return;
                    try {
                        var nlab = crow.add(String(idx + 1) + ".");
                        try { nlab.width(24); nlab.left(); } catch(e1){ }
                        cellColor(nlab, grayColor());
                    } catch(e2){ }
                    try {
                        var fc = crow.field(txt(cmds[idx]), act(function(s){
                            cmds[idx] = txt(s);
                            saveCmds(cmds);
                        }, "cmd-" + (idx + 1)));
                        try { fc.width(contentW() - 154); fc.left(); fc.padRight(4); } catch(e3){ }
                    } catch(e4){ }
                    try {
                        var ub = crow.button("↑", act(function(){
                            if(idx <= 0) return;
                            var tmp = cmds[idx - 1];
                            cmds[idx - 1] = cmds[idx];
                            cmds[idx] = tmp;
                            saveCmds(cmds);
                            rebuild();
                        }, "up"));
                        try { ub.width(32); ub.height(32); ub.padRight(2); } catch(e5){ }
                    } catch(e6){ }
                    try {
                        var db = crow.button("↓", act(function(){
                            if(idx + 1 >= cmds.length) return;
                            var tmp2 = cmds[idx + 1];
                            cmds[idx + 1] = cmds[idx];
                            cmds[idx] = tmp2;
                            saveCmds(cmds);
                            rebuild();
                        }, "down"));
                        try { db.width(32); db.height(32); db.padRight(2); } catch(e7){ }
                    } catch(e8){ }
                    try {
                        var xb = crow.button("×", act(function(){
                            cmds.splice(idx, 1);
                            saveCmds(cmds);
                            rebuild();
                        }, "del"));
                        try { xb.width(32); xb.height(32); } catch(e9){ }
                    } catch(e10){ }
                    addRow(crow);
                })(i);
            }
        }

        var arow = newRow();
        if(!nil(arow)){
            var eHex = hex6(c.emph);
            if(eHex === null) eHex = DEF_EMPH;
            var addLab = fmtIcon("[#" + eHex + "]:add:[] " + TSTR("gtb.client.addCmd", "添加新命令"));
            try {
                var ab = arow.button(addLab, act(function(){
                    var nextTpl = cmds.length === 0 ? L.DEFAULTS.clientCmds[0] : "";
                    cmds.push(nextTpl);
                    saveCmds(cmds);
                    rebuild();
                }, "addCmd"));
                try { ab.height(34); ab.padRight(8); } catch(e1){ }
            } catch(e2){ }
            var rstLab = TSTR("gtb.client.resetCmds", "恢复默认");
            try {
                var rb = arow.button(rstLab, act(function(){
                    saveCmds(L.DEFAULTS.clientCmds);
                    rebuild();
                }, rstLab));
                try { rb.height(34); } catch(e3){ }
            } catch(e4){ }
            addRow(arow);
        }

        subLine(TSTR("gtb.client.placeholders",
            "占位符：{pos} 坐标  {x}/{y}  {player} 玩家名  {id} 玩家ID  {reason} 原因  {rule} 规则；图标 :zoom: :planeOutline:；管理员指令 @team derelict"));

        var sampleCtx = {
            x: 120,
            y: 85,
            pos: "(120,85)",
            player: "Griefer",
            rawPlayer: "Griefer",
            id: "12",
            uuid: "abcd1234",
            reason: L.reasonText("reactorBoom"),
            rule: "reactorBoom"
        };
        var pHead = newRow();
        if(!nil(pHead)){
            try {
                var ph = pHead.add(TSTR("gtb.client.preview", "示例预览："));
                try { ph.left(); ph.padTop(4); } catch(e1){ }
                cellColor(ph, grayColor());
                cellScale(ph, 0.88);
            } catch(e2){ }
            addRow(pHead);
        }
        for(var pi = 0; pi < cmds.length; pi++){
            var rawTpl = L.trimStr(cmds[pi]);
            if(rawTpl === "") continue;
            var rendered = fmtIcon(L.formatClientCmd(rawTpl, sampleCtx));
            try {
                var pc = T.labelWrap(String(pi + 1) + ". " + rendered);
                try { pc.width(contentW() - 16); pc.left(); pc.padLeft(14); pc.padTop(1); } catch(e3){ }
                cellColor(pc, grayColor());
                cellScale(pc, 0.85);
                try { pc.row(); } catch(e4){ }
            } catch(e5){ }
        }
    }, TSTR("gtb.card.clientCmds.tip",
        "按从上到下的顺序逐条发送（间隔约 0.45 秒）。\n支持原版颜色标签与 :zoom: / :planeOutline: 图标。\n仅对同队且非管理员的其它玩家触发。"));
}

// ---------------------------------------------------------------- 设置页入口

function build(t, mk, api){
    T = t;
    SETTINGS_HOST = t;
    MK = mk;
    API = api;
    THEME = null;
    EMPH = null;
    GRAY = null;
    UPDATE_LBL = null;
    LIST_BODY = null;
    IN_CARD = false;
    COLOR_CACHE = {};

    try { L = api.lib; } catch(eLib){ L = null; }
    if(nil(L)){
        try { t.add("[scarlet]" + TSTR("gtb.err.noLib", "gtb-lib.js 未加载，界面不可用。")).left().row(); } catch(eTip){ }
        return;
    }

    var st = status();
    CUR_VER = "";
    try { CUR_VER = txt(st.version); } catch(e0){ CUR_VER = ""; }
    if(CUR_VER === ""){
        try { CUR_VER = txt(L.VERSION); } catch(e1){ CUR_VER = "?"; }
    }

    var c = cfg();
    try { t.defaults().pad(3).left(); } catch(e2){ }

    buildHeader(c, st);

    tabBar([
        ["general", TSTR("gtb.tab.general", "常规与语言")],
        ["behaviors", TSTR("gtb.tab.behaviors", "行为规则")],
        ["client", TSTR("gtb.tab.client", "从机反熊")],
        ["maintain", TSTR("gtb.tab.maintain", "维护与外观")]
    ], CUR_TAB, function(code){
        CUR_TAB = code;
        rebuild();
    });

    if(CUR_TAB === "behaviors"){
        buildBehaviors(c);
    } else if(CUR_TAB === "client"){
        buildClientTab(c, st);
    } else if(CUR_TAB === "maintain"){
        buildMaintainTab(c);
    } else {
        buildGeneralTab(c, st);
    }
}

module.exports = { build: build, buildBlacklist: buildBlacklist };
