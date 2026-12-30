// VideoWallpaper - a video plays as the wallpaper: behind the icons of the home screen, on the lock screen, or both.
//
// Where the video goes
//   Home Screen  The video view is put right above SpringBoard's wallpaper view when one can be recognised (a view
//                near the home screen whose class name has "Wallpaper" or "Poster" in it and that covers the
//                screen); otherwise it goes directly behind the home screen. The icons stay on top either way.
//   Lock Screen  The video view goes into SpringBoard's wallpaper window (the window below the lock screen, at a
//                negative window level) in front of the wallpaper.
// Where the video comes from
//   A link or a path, or Photos: the Photos library keeps its videos as files of its own in the folder
//   /var/mobile/Media/DCIM (<number>APPLE folders), which SpringBoard can read (it puts screenshots there). The
//   script looks the videos up there, newest first, or the one whose file name holds the text given in the settings.
// Playing  The player is told not to pause at the end, and a timer seeks to the start just before the video ends.
//          (A script cannot hand a block to SpringBoard, so AVPlayerLooper and the player's end notification are
//          out.) The video keeps playing until the tweak is switched off or jinsb lets go of SpringBoard: video
//          decoding costs power.
// Settings  package.json; read with pref(), changed with onPrefs().
const HOME = 'Home Screen', LOCK = 'Lock Screen', BOTH = 'Home and Lock Screen';
const FIT = 'Fit (letterbox)';
const LINK = 'From a link or path';

let on = true;
let targets = [], scannedAt = 0, dirty = true;
let slots = [], playerKey = null, debugWas = false;
let scanKey = null, scanAt = 0, scanHits = [];
let said = {};

function say(key, ...a) { if (said[key]) return; said[key] = true; log(...a); }
function clsName(v) { try { return String(v.class()); } catch (e) { return '?'; } }
function rectText(r) { return r && r.length >= 4 ? '{' + Math.round(r[0]) + ',' + Math.round(r[1]) + ',' + Math.round(r[2]) + ',' + Math.round(r[3]) + '}' : '?'; }
function same(a, b) { try { return a.isEqual(b) === true; } catch (e) { return false; } }
function frameOf(win) { const b = win.bounds(); return [0, 0, b[2], b[3]]; }

// ---------------- SpringBoard's windows and the home screen ----------------
function allWindows() {
  try { return cls('UIWindow').allWindowsIncludingInternalWindows_onlyVisibleWindows_(true, false) || []; }
  catch (e) { say('win', 'windows:', e); return []; }
}
// the window a wallpaper lives in for the lock screen: below the lock screen's own views, and named for it
function isLockWindow(w) {
  const n = clsName(w).toLowerCase();
  if (n.indexOf('wallpaper') < 0 && n.indexOf('poster') < 0) return false;
  try { return Number(w.windowLevel()) < 0; } catch (e) { return false; }
}
function lockWindows() {
  const all = allWindows().filter(isLockWindow);
  const secure = all.filter(w => clsName(w).toLowerCase().indexOf('secure') >= 0);
  return secure.length ? secure : all.slice(0, 1);
}
function homeAnchors() {
  for (const n of ['SBRootFolderView', 'SBIconListView']) {
    let a = [];
    try { a = views(n) || []; } catch (e) { say('views', 'views:', e); }
    if (a.length) return a;
  }
  return [];
}
function readTargets() {
  const where = String(pref('where') || HOME);
  const out = [];
  if (where === HOME || where === BOTH) {
    for (const a of homeAnchors()) {
      let w = null; try { w = a.window(); } catch (e) { }
      if (!w) continue;
      let hidden = false; try { hidden = w.isHidden(); } catch (e) { }
      if (hidden || out.some(t => same(t.win, w))) continue;
      out.push({ kind: 'home', win: w, anchor: a });
    }
  }
  if (where === LOCK || where === BOTH) {
    for (const w of lockWindows()) if (!out.some(t => same(t.win, w))) out.push({ kind: 'lock', win: w });
  }
  targets = out; scannedAt = Date.now(); dirty = false;
  log(where, '->', out.map(t => t.kind).join(' + ') || 'no window found yet');
  return out;
}

// ---------------- placing the video view ----------------
function looksLikeWallpaper(v) {
  const n = clsName(v).toLowerCase();
  return n.indexOf('wallpaper') >= 0 || n.indexOf('poster') >= 0;
}
function bigEnough(v, screen) {
  try { const f = v.frame(); return f[2] >= screen[2] * 0.8 && f[3] >= screen[3] * 0.8; } catch (e) { return false; }
}
// a wallpaper view behind `child` in `parent` (child null: anywhere in parent)
function wallpaperBehind(parent, child, screen) {
  let kids = [];
  try { kids = parent.subviews() || []; } catch (e) { return null; }
  for (const s of kids) {
    if (child && same(s, child)) break;
    if (looksLikeWallpaper(s) && bigEnough(s, screen)) return s;
  }
  return null;
}
function placeHome(slot, anchor, win) {
  const screen = win.bounds();
  let cur = anchor;
  for (let i = 0; i < 16 && cur; i++) {
    let parent = null; try { parent = cur.superview(); } catch (e) { }
    const beside = parent ? wallpaperBehind(parent, cur, screen) : null;      // a wallpaper the home screen stands above
    if (beside) { parent.insertSubview_aboveSubview_(slot.view, beside); return 'above ' + clsName(beside); }
    const inside = wallpaperBehind(cur, null, screen);                       // a wallpaper of its own (inside the home screen)
    if (inside) { cur.insertSubview_aboveSubview_(slot.view, inside); return 'above ' + clsName(inside); }
    if (!parent) break;
    cur = parent;
  }
  let sv = null; try { sv = anchor.superview(); } catch (e) { }
  if (sv) { sv.insertSubview_belowSubview_(slot.view, anchor); return 'behind ' + clsName(anchor); }
  return 'nowhere';
}
function placeLock(slot, win) {
  try { win.addSubview_(slot.view); win.bringSubviewToFront_(slot.view); return 'in ' + clsName(win); }
  catch (e) { return 'nowhere (' + e + ')'; }
}

// ---------------- the video: a link, a path, or a video from Photos ----------------
function isVideoName(n) {
  const l = String(n).toLowerCase();
  return l.endsWith('.mov') || l.endsWith('.mp4') || l.endsWith('.m4v');
}
function listDir(fm, dir) {
  try { const a = fm.contentsOfDirectoryAtPath_error_(dir, 0); return a || null; } catch (e) { return null; }
}
// the newest video in the Photos library, or the one whose file name holds `want` (empty: the newest)
function findPhotosVideo(want) {
  const fm = cls('NSFileManager').defaultManager();
  if (!fm) { say('nofm', 'Photos: SpringBoard has no file manager'); return ''; }
  let best = '', bestWhen = -1, seen = 0;
  for (const root of ['/var/mobile/Media/DCIM', '/private/var/mobile/Media/DCIM']) {
    const top = listDir(fm, root);
    if (!top) { if (root.indexOf('/private/') < 0) say('nodcim', 'Photos: cannot read', root); continue; }
    for (const folder of top) {
      if (!/^[0-9]+APPLE$/.test(folder) && !/^[0-9]+$/.test(folder)) continue;
      const base = root + '/' + folder;
      const list = listDir(fm, base) || [];
      for (const n of list) {
        if (!isVideoName(n)) continue;
        if (want && String(n).toLowerCase().indexOf(want) < 0) continue;
        seen++;
        const path = base + '/' + n;
        let when = 0;
        try {
          const attrs = fm.attributesOfItemAtPath_error_(path, 0);
          if (attrs && attrs.NSFileModificationDate) when = Number(attrs.NSFileModificationDate.timeIntervalSince1970()) || 0;
        } catch (e) { }
        if (when >= bestWhen) { bestWhen = when; best = path; }
      }
    }
    if (best) break;         // the second root is the same folder by its other name
  }
  if (best) { log('Photos:', seen, 'video(s) looked at, using', best); return best; }
  say('photonone:' + want, 'Photos: no video found', want ? 'with "' + want + '" in its name' : '', seen ? '' : '(or the Photos folder could not be read)');
  return '';
}
// what to play: an https URL, or a path; '' = nothing (and it has been said in the log)
function chosenVideo() {
  const source = String(pref('source') || LINK);
  if (source === LINK) return String(pref('url') || '').trim();
  const want = String(pref('name') || '').trim().toLowerCase();
  const key = source + '|' + want;
  if (key !== scanKey || Date.now() - scanAt > 20000) { scanKey = key; scanAt = Date.now(); scanHits = [findPhotosVideo(want)]; }
  return scanHits[0] || '';
}
function videoURL(s) {
  try {
    if (s.indexOf('://') >= 0) return cls('NSURL').URLWithString_(s);
    let ok = false;
    try { ok = cls('NSFileManager').defaultManager().fileExistsAtPath_(s) === true; } catch (e) { }
    if (!ok) say('nofile:' + s, 'video file not found:', s);
    return cls('NSURL').fileURLWithPath_(s);
  } catch (e) { say('url', 'not a usable video URL or path:', e); return null; }
}
function makePlayer(v) {
  const url = videoURL(v); if (!url) return null;
  let p = null;
  try { p = cls('AVPlayer').alloc().initWithURL_(url); } catch (e) { say('init', 'AVPlayer:', e); return null; }
  if (!p) return null;
  try { p.setActionAtItemEnd_(0); } catch (e) { say('end', 'setActionAtItemEnd:', e); }
  try { p.setMuted_(pref('sound') ? false : true); } catch (e) { say('mute', 'setMuted:', e); }
  try { p.play(); } catch (e) { say('play', 'play:', e); }
  return p;
}
function dropPlayer(s) {
  if (!s.player) return;
  try { s.player.pause(); } catch (e) { }
  try { s.layer.setPlayer_(null); } catch (e) { }
  s.player = null; s.lastStatus = -1;
}
function makeSlot(t) {
  const view = cls('UIView').alloc().initWithFrame_(frameOf(t.win));
  view.setUserInteractionEnabled_(false);
  view.setTag_(0x5657);
  whenGone(view, 'setHidden:', 1);
  const layer = cls('AVPlayerLayer').alloc().init();
  view.layer().addSublayer_(layer);
  const dim = cls('UIView').alloc().initWithFrame_(frameOf(t.win));
  dim.setUserInteractionEnabled_(false);
  dim.setBackgroundColor_(cls('UIColor').blackColor());
  view.addSubview_(dim);
  return { kind: t.kind, win: t.win, anchor: t.anchor, view: view, layer: layer, dim: dim, player: null, placed: null, said: null, lastStatus: -1 };
}
function attached(s) { try { return !!s.view.superview(); } catch (e) { return false; } }

function teardown() {
  for (const s of slots) { dropPlayer(s); try { s.view.removeFromSuperview(); } catch (e) { } }
  slots = [];
}

// ---------------- what the log says when the video does not show ----------------
function dumpTree(v, depth, maxDepth, budget) {
  if (!v || depth > maxDepth || budget.n <= 0) return;
  budget.n--;
  let f = null, hid = null, alpha = null, subs = 0;
  try { f = v.frame(); } catch (e) { }
  try { hid = v.isHidden(); } catch (e) { }
  try { alpha = v.alpha(); } catch (e) { }
  try { subs = (v.subviews() || []).length; } catch (e) { }
  log('tree', ' '.slice(0, depth * 2) + clsName(v), rectText(f), hid ? 'hidden' : 'shown', 'alpha', alpha, 'subviews', subs);
  if (depth === maxDepth) return;
  let kids = []; try { kids = v.subviews() || []; } catch (e) { return; }
  for (const k of kids) dumpTree(k, depth + 1, maxDepth, budget);
}
function dump() {
  const wins = allWindows();
  log('tree:', wins.length, 'window(s)');
  for (const w of wins) {
    let lvl = '', hid = '', fr = null;
    try { lvl = w.windowLevel(); } catch (e) { }
    try { hid = w.isHidden(); } catch (e) { }
    try { fr = w.frame(); } catch (e) { }
    log('tree window', clsName(w), 'level', lvl, hid ? 'hidden' : 'shown', rectText(fr));
  }
  for (const t of readTargets()) {
    log('tree target:', t.kind, clsName(t.win));
    dumpTree(t.win, 0, 2, { n: 70 });
    if (t.kind === 'home' && t.anchor) dumpTree(t.anchor, 0, 4, { n: 90 });
  }
  log('tree photos:', findPhotosVideo('') || 'none');
}

// ---------------- apply ----------------
function apply() {
  if (!on) { teardown(); return; }
  const video = chosenVideo();
  if (!video) {
    say('novideo:' + String(pref('source') || LINK), 'no video yet: choose one in the settings');
    teardown();
    return;
  }
  if (!cls('AVPlayer') || !cls('AVPlayerLayer')) {
    say('noav', 'AVPlayer / AVPlayerLayer are not loaded in SpringBoard: no video can play');
    return;
  }

  // a home screen that has gone (respring, rotation, the other display) is looked for again
  for (const t of targets) if (t.kind === 'home') { let w = null; try { w = t.anchor.window(); } catch (e) { } if (!w) dirty = true; }
  if (dirty || Date.now() - scannedAt > 30000) readTargets();

  const dbg = !!pref('debug');
  if (dbg && !debugWas) dump();
  debugWas = dbg;

  for (const s of slots.slice()) {
    if (!targets.some(t => same(t.win, s.win))) {
      dropPlayer(s); try { s.view.removeFromSuperview(); } catch (e) { }
      slots.splice(slots.indexOf(s), 1);
    }
  }
  const key = video + '|' + (pref('sound') ? '1' : '0');
  if (key !== playerKey) { for (const s of slots) dropPlayer(s); playerKey = key; }

  for (const t of targets) {
    let s = slots.find(x => same(x.win, t.win));
    if (!s) { s = makeSlot(t); slots.push(s); }
    if (!s.placed || !attached(s)) {
      if (!attached(s)) s.placed = t.kind === 'home' ? placeHome(s, t.anchor, t.win) : placeLock(s, t.win);
      if (s.said !== s.placed) { s.said = s.placed; log('video view', t.kind, s.placed); }
    }
    if (!s.player) {
      s.player = makePlayer(video);
      if (s.player) {
        try { whenGone(s.player, 'setRate:', 0); } catch (e) { }
        try { s.layer.setPlayer_(s.player); } catch (e) { say('setplayer', 'setPlayer:', e); }
      }
    }
    const b = frameOf(t.win);
    try { s.view.setFrame_(b); } catch (e) { }
    try { s.layer.setFrame_([0, 0, b[2], b[3]]); } catch (e) { }
    try { s.dim.setFrame_([0, 0, b[2], b[3]]); } catch (e) { }
    try { s.dim.setAlpha_(Math.max(0, Math.min(80, Number(pref('dim') || 0))) / 100); } catch (e) { }
    try {
      s.layer.setVideoGravity_(String(pref('fit') || FIT) === FIT ? 'AVLayerVideoGravityResizeAspect' : 'AVLayerVideoGravityResizeAspectFill');
    } catch (e) { say('gravity', 'setVideoGravity:', e); }
    if (s.player) { try { s.player.play(); } catch (e) { } }
  }
}

// the video loops: just before the end it goes back to the start
every(0.25, () => {
  if (!on) return;
  for (const s of slots) {
    const p = s.player; if (!p) continue;
    try {
      const item = p.currentItem(); if (!item) continue;
      const st = item.status();
      if (st !== s.lastStatus) {
        s.lastStatus = st;
        log('video', st === 1 ? 'ready' : st === 2 ? 'failed' : 'loading', st === 2 ? String(item.error()) : '');
      }
      const d = item.duration() || [0, 1, 1, 0], c = p.currentTime() || [0, 1, 1, 0];
      const dur = d[1] ? d[0] / d[1] : 0, at = c[1] ? c[0] / c[1] : 0;
      if (dur > 0.05 && at >= dur - 0.12) p.seekToTime_([0, 1, 1, 0]);
    } catch (e) { say('tick', 'loop:', e); }
  }
});

apply();
every(3, apply);
onPrefs(() => { scanAt = 0; apply(); });
onSwitch(state => { on = state; apply(); });
