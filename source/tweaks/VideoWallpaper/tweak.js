// VideoWallpaper - a video plays as the wallpaper: behind the icons of the home screen, on the lock screen, or both.
//
// Where the video goes
//   Home Screen  The video view is put right above SpringBoard's wallpaper view when one can be recognised (a view
//                near the home screen whose class name has "Wallpaper" or "Poster" in it and that covers the
//                screen); otherwise it goes directly behind the home screen. The icons stay on top either way.
//   Lock Screen  The video view goes into SpringBoard's wallpaper window (the window below the lock screen, at a
//                negative window level, or named ...SecureWindow) in front of the wallpaper.
// Where the video comes from
//   The Apple photos picker (PHPickerViewController, shown in a window of the tweak's own; videos only). The picker
//   is configured with SpringBoard's PHPhotoLibrary, so a picked result carries the Photos asset identifier; the
//   tweak resolves that asset (PHAsset) and takes its original video file path (or a resource's file URL), falling
//   back to the original file name in the Photos library folder (/var/mobile/Media/DCIM, <number>APPLE folders),
//   and keeps the path in SpringBoard's own settings, so it is there after a restart.
//   The picker's delegate: where the engine makes classes (jinsb 2.6 and later), the tweak makes a small class of
//   its own in SpringBoard whose picker:didFinishPicking: is a hook, and gets the picker and its results as they
//   are. Where newClass's borrowed zero-return method does not fit this iOS build, the same class is made through the
//   resident engine's runtime tools, with its forwarding capture block as the method's code and the hook installed
//   before the class is registered. Where no class can be made, the delegate is an object of a class SpringBoard
//   hardly uses, with three of its methods hooked: it says it answers picker:didFinishPicking:, gives a signature for
//   it, and receives it in its forwardInvocation:. A script cannot read the arguments out of that NSInvocation, so
//   the invocation is sent on, with the selector of -[NSUserDefaults setObject:forKey:], to SpringBoard's user
//   defaults, where a hook on that method hands its two objects (the picker and its results) to the script.
//   Note: in the engine inside jinsb, the names in RLLocalClasses.h (NSValue, NSData, NSMethodSignature, NSURL,
//   NSString, ...) are classes of the jinsb app, not of SpringBoard. Classes SpringBoard itself must work with are
//   asked from SpringBoard here (see sbClass below).
// Playing  A timer seeks to the start just before the video ends. The video keeps playing until the tweak is
//          switched off or jinsb lets go of SpringBoard.
// Settings  package.json; read with pref(), changed with onPrefs().
const HOME = 'Home Screen', LOCK = 'Lock Screen', BOTH = 'Home and Lock Screen';
const FIT = 'Fit (letterbox)';
const DELEGATE_CLASSES = ['NSFileCoordinator', 'NSOrthography', 'UITextChecker', 'NSMetadataQuery', 'NSLinguisticTagger'];

let on = true;
let targets = [], scannedAt = 0, dirty = true;
let slots = [], playerKey = null, debugWas = false;
let chosenPath = null, chosenRead = false;
let pickerUp = false, pickerObj = null, pickerWindow = null, pickerVC = null, oldPicker = null;
let delegateObj = null, delegateTried = '', rechooseWas = false, autoPickerDone = false;
let sbSig = null, sbURLClass = null;
let echoOn = false, echoTried = false, catching = false, caught = null;
const sbClasses = {};
let said = {};

function err(e) { try { return e && e.message ? String(e.message) : String(e); } catch (x) { return 'unknown error'; } }
function say(key, ...a) { if (said[key]) return; said[key] = true; log(...a); }
function clsName(v) {
  if (!v) return '?';
  try { const n = String(v.class()); if (n && n !== '?' && n !== 'null' && n.indexOf('undefined') < 0) return n; } catch (e) { }
  for (const how of [() => v.description(), () => v]) {
    try { const m = /^<([A-Za-z_][A-Za-z0-9_]*)/.exec(String(how())); if (m) return m[1]; } catch (e) { }
  }
  return '?';
}
function rectText(r) { return r && r.length >= 4 ? '{' + Math.round(r[0]) + ',' + Math.round(r[1]) + ',' + Math.round(r[2]) + ',' + Math.round(r[3]) + '}' : '?'; }
function same(a, b) {
  if (a === b) return true;
  try { const r = a.isEqual(b); return r === true || r === 1 || r === '1'; } catch (e) { return false; }
}
function frameOf(win) { const b = win.bounds(); return [0, 0, b[2], b[3]]; }

// ---------------- SpringBoard's windows and the home screen ----------------
function allWindows() {
  try { return cls('UIWindow').allWindowsIncludingInternalWindows_onlyVisibleWindows_(true, false) || []; }
  catch (e) { say('win', 'windows:', err(e)); return []; }
}
// SpringBoard's windows, looked for in more than one way: views() hands back the views the engine itself walked,
// while the class method's list may hold plain copies (jinsb 2.6 and later run the script inside SpringBoard).
function windowList() {
  const out = [];
  const add = list => {
    try {
      for (const w of list || []) if (w && typeof w === 'object' && !out.some(x => same(x, w))) out.push(w);
    } catch (e) { say('views', 'views:', err(e)); }
  };
  try { add(allWindows()); } catch (e) { say('win', 'windows:', err(e)); }
  if (!out.length) { try { add(views('UIWindow')); } catch (e) { say('views', 'views:', err(e)); } }
  return out;
}
function levelText(w) { try { return String(w.windowLevel()); } catch (e) { return '?'; } }
// the window a wallpaper lives in for the lock screen: below the lock screen's own views, and named for it
function isLockWindow(w) {
  const n = clsName(w).toLowerCase();
  if (n.indexOf('wallpaper') < 0 && n.indexOf('poster') < 0) return false;
  if (n.indexOf('secure') >= 0) return true;      // the lock screen's own wallpaper window, whatever its level reads as
  try { return Number(w.windowLevel()) < 0; } catch (e) { return false; }
}
function lockWindows() {
  const byName = [];
  try { for (const w of views('_SBWallpaperSecureWindow') || []) if (w && typeof w === 'object' && !byName.some(x => same(x, w))) byName.push(w); }
  catch (e) { say('views', 'views:', err(e)); }
  const wins = windowList();
  const found = wins.filter(isLockWindow);
  if (!byName.length && !found.length) say('nowin', 'windows seen:', wins.length, wins.slice(0, 12).map(w => clsName(w) + ' ' + levelText(w)).join(', ') || 'none');
  const secure = found.filter(w => clsName(w).toLowerCase().indexOf('secure') >= 0);
  for (const w of byName) if (!secure.some(x => same(x, w))) secure.push(w);
  if (secure.length) return secure;
  return found.length ? found.slice(0, 1) : byName.slice(0, 1);
}
function homeAnchors() {
  for (const n of ['SBRootFolderView', 'SBIconListView']) {
    let a = [];
    try { a = views(n) || []; } catch (e) { say('views', 'views:', err(e)); }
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
    if (beside) { parent.insertSubview_aboveSubview_(slot.view, beside); slot.follow = beside; slot.followTransform = true; return 'above ' + clsName(beside); }
    const inside = wallpaperBehind(cur, null, screen);                       // a wallpaper of its own (inside the home screen)
    if (inside) { cur.insertSubview_aboveSubview_(slot.view, inside); slot.follow = inside; slot.followTransform = true; return 'above ' + clsName(inside); }
    if (!parent) break;
    cur = parent;
  }
  let sv = null; try { sv = anchor.superview(); } catch (e) { }
  if (sv) { sv.insertSubview_belowSubview_(slot.view, anchor); slot.follow = sv; slot.followBounds = true; return 'behind ' + clsName(anchor); }
  return 'nowhere';
}
function placeLock(slot, win) {
  try { win.addSubview_(slot.view); win.bringSubviewToFront_(slot.view); slot.follow = win; slot.followBounds = true; return 'in ' + clsName(win); }
  catch (e) { return 'nowhere (' + e + ')'; }
}
// the rectangle a slot should cover: the wallpaper view it was put beside, or its window. Following the wallpaper keeps
// the video upright and the right size when the Duo's outer or inner display turns.
function slotFrame(s) {
  try {
    if (s.follow) {
      if (s.followBounds) {
        const b = s.follow.bounds();
        if (b && b[2] > 1 && b[3] > 1) return [0, 0, b[2], b[3]];
      } else {
        const f = s.follow.frame();
        if (f && f[2] > 1 && f[3] > 1) return f;
      }
    }
  } catch (e) { }
  try { return frameOf(s.win); } catch (e) { return [0, 0, 1, 1]; }
}
function frameDiffers(a, b) {
  if (!a || !b) return true;
  return Math.abs(a[0] - b[0]) > 0.5 || Math.abs(a[1] - b[1]) > 0.5 ||
         Math.abs(a[2] - b[2]) > 0.5 || Math.abs(a[3] - b[3]) > 0.5;
}
// Copy the wallpaper's bounds, center and transform rather than its frame: on the Duo's inner display SpringBoard
// rotates that view, and a frame alone leaves the video sideways. Bounds and center keep the layer upright in it.
function fitSlot(s) {
  try {
    if (s.followTransform) {
      const b = s.follow.bounds(), c = s.follow.center(), t = s.follow.transform();
      if (b && b[2] > 1 && b[3] > 1 && c && t && t.length >= 6) {
        const changed = frameDiffers(s.frame, [0, 0, b[2], b[3]]) || frameDiffers(s.center, c) ||
                        !s.transform || s.transform.some((v, i) => Math.abs(v - t[i]) > 0.0001);
        if (changed) {
          s.frame = [0, 0, b[2], b[3]]; s.center = c; s.transform = t.slice();
          try { s.view.setBounds_([0, 0, b[2], b[3]]); } catch (e) { }
          try { s.view.setCenter_(c); } catch (e) { }
          try { s.view.setTransform_(t); } catch (e) { say('transform', 'setTransform:', err(e)); }
          try { s.layer.setFrame_([0, 0, b[2], b[3]]); } catch (e) { }
          try { s.dim.setFrame_([0, 0, b[2], b[3]]); } catch (e) { }
        }
        return;
      }
    }
  } catch (e) { }
  const b = slotFrame(s);
  if (!frameDiffers(s.frame, b)) return;
  s.frame = b; s.center = null; s.transform = null;
  try { s.view.setFrame_(b); } catch (e) { }
  try { s.layer.setFrame_([0, 0, b[2], b[3]]); } catch (e) { }
  try { s.dim.setFrame_([0, 0, b[2], b[3]]); } catch (e) { }
}

// ---------------- the video: found again by the name the photos picker gives ----------------
function isVideoName(n) {
  const l = String(n).toLowerCase();
  return l.endsWith('.mov') || l.endsWith('.mp4') || l.endsWith('.m4v');
}
function baseName(n) {
  const l = String(n).toLowerCase();
  const i = l.lastIndexOf('.');
  return i > 0 ? l.slice(0, i) : l;
}
function listDir(fm, dir) {
  try { const a = fm.contentsOfDirectoryAtPath_error_(dir, 0); return a || null; } catch (e) { return null; }
}
// the video with exactly this file name (what the photos picker says it picked)
function findVideoByName(name) {
  const fm = cls('NSFileManager').defaultManager(); if (!fm) return '';
  const want = String(name || '').trim().toLowerCase();
  if (!want) return '';
  const base = baseName(want);
  for (const root of ['/var/mobile/Media/DCIM', '/private/var/mobile/Media/DCIM']) {
    const top = listDir(fm, root);
    if (!top) { if (root.indexOf('/private/') < 0) say('nodcim', 'Photos: cannot read', root); continue; }
    for (const folder of top) {
      if (!/^[0-9]+APPLE$/.test(folder) && !/^[0-9]+$/.test(folder)) continue;
      const dir = root + '/' + folder;
      const list = listDir(fm, dir) || [];
      for (const n of list) {
        if (!isVideoName(n)) continue;
        const l = String(n).toLowerCase();
        if (l === want || l === base + '.mov' || l === base + '.mp4' || baseName(l) === base) return dir + '/' + n;
      }
    }
  }
  return '';
}
// the video the photos picker picked last: kept in SpringBoard's own settings, so it is there after a restart
function savedVideoPath() {
  if (chosenRead) return chosenPath || '';
  chosenRead = true; chosenPath = '';
  try {
    const s = cls('NSUserDefaults').standardUserDefaults().stringForKey_('videowallpaper-picked');
    if (s) chosenPath = String(s).trim();
  } catch (e) { say('savedread', 'picker: saved video:', err(e)); }
  if (chosenPath) log('picker: the picked video is', chosenPath);
  return chosenPath || '';
}
function saveVideoPath(p) {
  chosenPath = p; chosenRead = true;
  try {
    const d = cls('NSUserDefaults').standardUserDefaults();
    d.setObject_forKey_(p, 'videowallpaper-picked');
    try { d.synchronize(); } catch (e) { }
  } catch (e) { say('savedwrite', 'picker: save video:', err(e)); }
}
// a URL made by SpringBoard (the script's own NSURL is the jinsb app's)
function sbURL(s) {
  try {
    if (!sbURLClass) {
      const list = cls('NSFileManager').defaultManager().URLsForDirectory_inDomains_(13, 1);
      const u = list && (list.objectAtIndex_ ? list.objectAtIndex_(0) : list[0]);   // the resident engine hands back a JS array
      if (u) sbURLClass = u.class();
    }
    if (sbURLClass) {
      const x = s.indexOf('://') >= 0 ? sbURLClass.URLWithString_(s) : sbURLClass.fileURLWithPath_(s);
      if (x) return x;
    }
  } catch (e) { say('sburl', 'URL:', err(e)); }
  try { return s.indexOf('://') >= 0 ? cls('NSURL').URLWithString_(s) : cls('NSURL').fileURLWithPath_(s); }
  catch (e) { say('url', 'not a usable video URL or path:', err(e)); return null; }
}
function videoURL(s) {
  if (s.indexOf('://') < 0) {
    let ok = false;
    try { ok = cls('NSFileManager').defaultManager().fileExistsAtPath_(s) === true; } catch (e) { }
    if (!ok) say('nofile:' + s, 'video file not found:', s);
  }
  return sbURL(s);
}
// An AVPlayer takes the audio session the moment it plays and, with the default category, stops whatever else is
// playing (the Music app). A category that mixes with other audio keeps Music going; the player is muted unless the
// sound setting is on.
function mixWithOtherAudio() {
  try {
    let k = cls('AVAudioSession');
    if (!k) { try { cls('NSBundle').bundleWithPath_('/System/Library/Frameworks/AVFAudio.framework').load(); } catch (e) { } k = cls('AVAudioSession'); }
    if (!k) { say('noaudio', 'audio session: AVAudioSession is not loaded in SpringBoard'); return; }
    const s = k.sharedInstance(); if (!s) return;
    try {
      if (s.setCategory_withOptions_error_('AVAudioSessionCategoryPlayback', 1, null)) return;   // 1: MixWithOthers
    } catch (e) { say('audiocat', 'audio session category:', err(e)); }
    try { s.setCategory_error_('AVAudioSessionCategoryAmbient', null); }    // Ambient mixes with other audio too
    catch (e) { say('audiocat2', 'audio session category:', err(e)); }
  } catch (e) { say('audioses', 'audio session:', err(e)); }
}
function makePlayer(v) {
  mixWithOtherAudio();
  const url = videoURL(v); if (!url) return null;
  let p = null;
  try { p = cls('AVPlayer').alloc().initWithURL_(url); } catch (e) { say('init', 'AVPlayer:', err(e)); return null; }
  if (!p) return null;
  try { p.setMuted_(pref('sound') ? false : true); } catch (e) { say('mute', 'setMuted:', err(e)); }
  try { p.play(); } catch (e) { say('play', 'play:', err(e)); }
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
  return { kind: t.kind, win: t.win, anchor: t.anchor, view: view, layer: layer, dim: dim, player: null,
           placed: null, said: null, lastStatus: -1, follow: null, followBounds: false, followTransform: false,
           frame: null, center: null, transform: null, dimValue: -1, fit: null };
}
function attached(s) { try { return !!s.view.superview(); } catch (e) { return false; } }

function teardown() {
  for (const s of slots) { dropPlayer(s); try { s.view.removeFromSuperview(); } catch (e) { } }
  slots = [];
}

// ---------------- the photos picker ----------------
function ensurePhotosUI() {
  if (cls('PHPickerViewController')) return true;
  for (const path of ['/System/Library/Frameworks/PhotosUI.framework', '/System/Library/PrivateFrameworks/PhotosUIPrivate.framework']) {
    let r = null;
    try { r = cls('NSBundle').bundleWithPath_(path).load(); } catch (e) { log('picker: loading', path, err(e)); }
    log('picker: load', path, '->', r);
    if (cls('PHPickerViewController')) return true;
  }
  return !!cls('PHPickerViewController');
}
function ensurePhotos() {
  if (cls('PHPhotoLibrary') && cls('PHAsset')) return true;
  try { cls('NSBundle').bundleWithPath_('/System/Library/Frameworks/Photos.framework').load(); } catch (e) { log('picker: loading Photos:', err(e)); }
  return !!(cls('PHPhotoLibrary') && cls('PHAsset'));
}
// a class of SpringBoard itself, also one whose name jinsb keeps local (NSMethodSignature, NSValue, ...)
function sbClass(name) {
  if (sbClasses[name]) return sbClasses[name];
  try {
    const b = cls('NSBundle').mainBundle();
    const k = b ? b.classNamed_(name) : null;
    if (k) { sbClasses[name] = k; return k; }
    log('SpringBoard has no class', name);
  } catch (e) { log('SpringBoard class', name + ':', err(e)); }
  return null;
}
// the picker's signature: the same shape as picker:didFinishPicking: (void, two objects), made by SpringBoard
function pickerSignature() {
  if (sbSig) return sbSig;
  try {
    const k = sbClass('NSMethodSignature');
    if (k) sbSig = k.signatureWithObjCTypes_('v@:@@');
    if (!sbSig) log('picker: SpringBoard made no signature');
  } catch (e) { log('picker: signature:', err(e)); }
  return sbSig;
}
// SpringBoard's user defaults: the object the picker's results are sent through (see picked below)
function defaultsObject() {
  try { return cls('NSUserDefaults').standardUserDefaults(); } catch (e) { log('picker: defaults:', err(e)); return null; }
}
// The choice the picker made comes in the arguments of picker:didFinishPicking:, which a script cannot read out of
// its NSInvocation. So the NSInvocation is sent again, as -[NSUserDefaults setObject:forKey:], to the user defaults:
// the hook below receives its two objects (the picker and its results) and keeps the second one.
function installEcho() {
  if (echoTried) return echoOn;
  echoTried = true;
  const d = defaultsObject();
  const names = [];
  if (d) { try { const n = clsName(d); if (n && n !== '?') names.push(n); } catch (e) { } }
  if (names.indexOf('NSUserDefaults') < 0) names.push('NSUserDefaults');
  for (const n of names) {
    let ok = false;
    try {
      ok = hook(n, 'setObject:forKey:', (self, orig, value, key) => {
        if (catching) { catching = false; caught = key; return 0; }
        return orig();
      });
    } catch (e) { log('picker: hook on', n, err(e)); }
    if (ok) { echoOn = true; log('picker: the choice comes back through -[' + n + ' setObject:forKey:]'); return true; }
    log('picker:', n, 'has no setObject:forKey: to hook');
  }
  log('picker: no method to carry the choice back');
  return false;
}
function closePicker() {
  if (pickerObj) { try { pickerObj.dismissViewControllerAnimated_completion_(true, null); } catch (e) { say('dismiss', 'picker: dismiss:', err(e)); } }
  // The window the picker was shown in sits above every other window; left visible and empty it swallows every
  // touch on the display it was made for. Hide it, and keep it (and the picker) a while so the dismissal can finish.
  if (pickerWindow) {
    try { pickerWindow.setHidden_(true); } catch (e) { say('hidehost', 'picker: hide host:', err(e)); }
    oldPicker = { win: pickerWindow, vc: pickerVC, picker: pickerObj };
  }
  pickerUp = false; pickerObj = null; pickerWindow = null; pickerVC = null;
}
function listCount(a) {
  if (!a) return 0;
  if (a.length !== undefined) { try { return Number(a.length); } catch (e) { } }
  try { return Number(a.count()); } catch (e) { return 0; }
}
function listAt(a, i) {
  if (!a) return null;
  if (a.length !== undefined) { try { return a[i]; } catch (e) { } }
  try { return a.objectAtIndex_(i); } catch (e) { return null; }
}
function pathFrom(v) {
  if (!v) return '';
  try { const p = v.path(); if (p) return String(p); } catch (e) { }
  let s = '';
  try { s = String(v); } catch (e) { return ''; }
  if (s.indexOf('file://') === 0) {
    try { const u = sbURL(s); if (u) { const p = u.path(); if (p) return String(p); } } catch (e) { }
  }
  return s;
}
function existingFile(p) {
  const s = String(p || '').trim(); if (!s) return '';
  try { return cls('NSFileManager').defaultManager().fileExistsAtPath_(s) === true ? s : ''; } catch (e) { return ''; }
}
// the video behind a picked Photos asset: its file in the library, or the Photos folder file of the same name
function videoFromAsset(id) {
  const want = String(id || '').trim(); if (!want) return '';
  if (!ensurePhotos()) { log('picker: Photos is not in SpringBoard'); return ''; }
  let status = -1;
  try { status = Number(cls('PHPhotoLibrary').authorizationStatus()); } catch (e) { log('picker: Photos status:', err(e)); }
  if (status >= 0) log('picker: SpringBoard Photos access', status);
  if (status >= 0 && status < 3) { log('picker: Photos is not readable here (status', status + ')'); return ''; }
  let fetch = null;
  try {
    const ids = cls('NSArray').arrayWithObject_(want);
    fetch = cls('PHAsset').fetchAssetsWithLocalIdentifiers_options_(ids, null);
  } catch (e) { log('picker: Photos asset fetch:', err(e)); return ''; }
  const n = fetch ? Number(fetch.count()) : 0;
  log('picker: Photos found', n, 'asset(s) for', want);
  if (!n) return '';
  let asset = null;
  try { asset = fetch.firstObject(); } catch (e) { }
  if (!asset) { try { asset = fetch.objectAtIndex_(0); } catch (e) { } }
  if (!asset) return '';
  for (const m of ['pathForOriginalVideoFile', 'pathForTrimmedVideoFile', 'pathForOriginalFile', 'mainFileURL']) {
    try {
      const p = existingFile(pathFrom(asset[m]()));
      if (p) { log('picker: the Photos asset file is', p); return p; }
    } catch (e) { log('picker: asset', m, err(e)); }
  }
  let fname = '';
  for (const m of ['originalFileName', 'filename']) {
    try { const s = String(asset[m]() || ''); if (s) { log('picker: asset', m, s); if (!fname) fname = s; } } catch (e) { }
  }
  let resources = [];
  try { resources = cls('PHAssetResource').assetResourcesForAsset_(asset) || []; } catch (e) { log('picker: asset resources:', err(e)); }
  const rn = listCount(resources);
  log('picker: resources', rn);
  for (let i = 0; i < rn; i++) {
    const r = listAt(resources, i); if (!r) continue;
    let kind = '?', uti = '', fn = '';
    try { kind = String(r.type()); } catch (e) { }
    try { uti = String(r.uniformTypeIdentifier() || ''); } catch (e) { }
    try { fn = String(r.originalFilename() || ''); } catch (e) { }
    log('picker: resource', i, kind, uti, fn);
    const videoKind = kind === '2' || kind === '6' || /movie|video|quicktime|mpeg/i.test(uti) || (fn && isVideoName(fn));
    if (videoKind) {
      for (const m of ['privateFileURL', 'fileURL']) {
        try {
          const p = existingFile(pathFrom(r[m]()));
          if (p) { log('picker: resource', m, p); return p; }
        } catch (e) { }
      }
    }
    if (fn && isVideoName(fn)) {
      if (!fname) fname = fn;
      const p = findVideoByName(fn);
      if (p) { log('picker: resource file', fn, p); return p; }
    }
  }
  if (fname) {
    const p = findVideoByName(fname);
    if (p) { log('picker: asset file', fname, p); return p; }
    log('picker: no file named', fname, 'in the Photos folder');
  }
  return '';
}
// the choice the picker made: the list of PHPickerResult it gives to picker:didFinishPicking:
function onPicked(picker, results) {
  log('picker: a choice came back');
  let name = '', assetId = '';
  try {
    const n = listCount(results);
    log('picker: results', n);
    if (n > 0) {
      const res = listAt(results, 0);
      if (res) {
        try {
          const prov = res.itemProvider();
          try { name = String(prov.suggestedName() || ''); } catch (e) { say('suggested', 'picker: suggestedName:', err(e)); }
        } catch (e) { say('provider', 'picker: itemProvider:', err(e)); }
        log('picker: name', name);
        try { assetId = String(res.assetIdentifier() || ''); } catch (e) { assetId = ''; }
        log('picker: asset', assetId);
      }
    } else log('picker: nothing was picked');
  } catch (e) { log('picker: reading the choice:', err(e)); }
  if (picker && !pickerObj) pickerObj = picker;
  closePicker();
  let chosen = '';
  if (assetId) chosen = videoFromAsset(assetId);
  if (!chosen && name) {
    chosen = findVideoByName(name);
    if (chosen) log('picker: the video named', name, 'is', chosen);
  }
  if (chosen) {
    saveVideoPath(chosen);
    log('picker: the video is', chosen);
  } else {
    log('picker: no video file found for the choice', assetId || name || '(empty)');
  }
  apply();
}
// the fallback delegate's path: the results are read out of the echoed -[NSUserDefaults setObject:forKey:]
function picked(inv) {
  caught = null; catching = true;
  try {
    const d = defaultsObject();
    if (!installEcho() || !d) catching = false;
    else {
      inv.setSelector_('setObject:forKey:');
      inv.invokeWithTarget_(d);
    }
    if (catching) { catching = false; log('picker: the hook did not see the choice'); }
  } catch (e) { catching = false; log('picker: sending the choice to the hook:', err(e)); }
  const results = caught; caught = null;
  onPicked(null, results);
}
// an object of a class SpringBoard hardly uses, dressed up as the picker's delegate
function delegateFor() {
  if (delegateObj) return delegateObj;
  for (const n of DELEGATE_CLASSES) {
    if (delegateTried.indexOf(' ' + n + ' ') >= 0) continue;
    let k = null; try { k = cls(n); } catch (e) { }
    if (!k) continue;
    let o = null; try { o = k.alloc().init(); } catch (e) { }
    if (!o) continue;
    delegateTried += ' ' + n + ' ';
    let a = false, b = false, c = false;
    try {
      a = hook(n, 'respondsToSelector:', (self, orig, sel) => {
        if (String(sel) === 'picker:didFinishPicking:') return true;
        return orig(sel);
      });
      b = hook(n, 'methodSignatureForSelector:', (self, orig, sel) => {
        if (String(sel) === 'picker:didFinishPicking:') { const sig = pickerSignature(); if (sig) return sig; }
        return orig(sel);
      });
      c = hook(n, 'forwardInvocation:', (self, orig, inv) => {
        let sel = '';
        try { sel = String(inv.selector()); } catch (e) { }
        if (sel === 'picker:didFinishPicking:') { picked(inv); return null; }
        return orig(inv);
      });
    } catch (e) { log('picker: hooks on', n, err(e)); }
    if (a && b && c) { delegateObj = o; log('picker: the delegate is an object of', n); return o; }
    log('picker:', n, 'cannot be the delegate', a, b, c);
  }
  return null;
}
// A class of the tweak's own in SpringBoard, for the engines that make one (jinsb 2.6 and later: newClass). The
// picker asks its delegate for picker:didFinishPicking:, and the hook on that method gets the picker and its
// results as they are; the fallback above is for the engines that cannot hook those methods from inside.
let ownDelegateClass = null;
function ownDelegate() {
  if (delegateObj) return delegateObj;
  if (typeof newClass !== 'function') return null;
  const types = 'v24@0:8@16@24';      // void, self, _cmd, the picker, the results (two colons, so two objects)
  const name = 'VWPickerDelegate17';  // a new name: an older try may have left a class with the wrong signature behind
  const methods = {
    'picker:didFinishPicking:': [types, (self, orig, picker, results) => {
      try { onPicked(picker, results); } catch (e) { log('picker: choice:', err(e)); }
    }]
  };
  try {
    const c = newClass(name, 'NSObject', methods);
    if (!c) return null;
    const o = c.alloc().init();
    if (!o) return null;
    ownDelegateClass = c; delegateObj = o;
    log('picker: the delegate is a class of the tweak');
    return o;
  } catch (e) { log('picker: newClass:', err(e)); }
  // resident.js's newClass borrows -[NSObject isProxy] as a method that returns nil. That instruction pattern is not
  // the same on every iOS build, so make the little class through the runtime tools the same engine exposes: its own
  // forwarding capture block is the method's code, not a borrowed constant. The hook is installed before the class is
  // registered, hence no caller can reach a method that is not ready yet. Nothing is called with a null class or code.
  try {
    const t = typeof globalThis === 'object' && globalThis.__jinsb && globalThis.__jinsb.tools;
    if (!t || typeof t.C !== 'function' || typeof t.CLASS !== 'function' || typeof t.SEL !== 'function' ||
        typeof t.mem !== 'function' || typeof t.block !== 'function' || typeof t.classHandle !== 'function') throw new Error('the engine has no runtime tools');
    let c = t.CLASS(name), b = null;
    if (!c) {
      const nso = t.CLASS('NSObject'); if (!nso) throw new Error('SpringBoard has no NSObject');
      c = t.C('objc_allocateClassPair', nso, t.mem(name), 0n); if (!c) throw new Error('objc_allocateClassPair returned null');
      b = t.block(() => undefined, '@');                   // the forwarding block the engine uses for every hooked method
      const capture = t.C('__NSMakeSpecialForwardingCaptureBlock', t.mem('v^v^v@@'), b.p);
      if (!capture) throw new Error('__NSMakeSpecialForwardingCaptureBlock returned null');
      const code = t.C('imp_implementationWithBlock', capture); if (!code) throw new Error('imp_implementationWithBlock returned null');
      if (!t.C('class_addMethod', c, t.SEL('picker:didFinishPicking:'), code, t.mem(types))) throw new Error('class_addMethod returned false');
      t.C('objc_registerClassPair', c);
    }
    if (!hook(name, 'picker:didFinishPicking:', methods['picker:didFinishPicking:'][1])) throw new Error('hook returned false');
    const k = t.classHandle(c), o = k.alloc().init(); if (!o) throw new Error('the delegate could not be allocated');
    ownDelegateClass = k; delegateObj = o;
    log('picker: the delegate is a class made through the runtime');
    return o;
  } catch (e) { log('picker: runtime delegate:', err(e)); return null; }
}
// the scene of SpringBoard's own interface: the one an application window belongs to (the engine's tweaks do it so)
function appScene() {
  try { const s = cls('UIApplication').sharedApplication().windowSceneManager().activeDisplayWindowScene(); if (s) return s; } catch (e) { }
  try {
    const app = cls('UIApplication').sharedApplication();
    let best = null, most = -1;
    for (const s of app.connectedScenes().allObjects()) {
      if (!s || !s.isKindOfClass_(cls('UIWindowScene'))) continue;
      let n = 0;
      try { if (s.activationState() === 0) n += 1; } catch (e) { }
      try { if (String(s.session().role()) === 'UIWindowSceneSessionRoleApplication') n += 2; } catch (e) { }
      if (n > most) { most = n; best = s; }
    }
    return best;
  } catch (e) { log('picker: scenes:', err(e)); return null; }
}
function pickerHost() {
  if (pickerVC) return pickerVC;
  let scene = appScene();
  if (!scene) { for (const w of windowList()) { try { scene = w.windowScene(); } catch (e) { } if (scene) break; } }
  try {
    oldPicker = null;                 // the last picker's window has long finished dismissing
    const vc = cls('UIViewController').alloc().init();
    const empty = cls('UIWindow').alloc();
    const win = scene ? empty.initWithWindowScene_(scene) : empty.initWithFrame_(cls('UIScreen').mainScreen().bounds());
    if (!win) return null;
    try { win.setWindowLevel_(5000); } catch (e) { }
    win.setRootViewController_(vc);
    win.setHidden_(false);
    whenGone(win, 'setHidden:', 1);
    pickerWindow = win; pickerVC = vc;
    log('picker: host window ready');
    return vc;
  } catch (e) { log('picker: host window:', err(e)); return null; }
}
function presentPicker() {
  if (pickerUp) { log('picker: it is open already'); return; }
  if (!on) { log('picker: the tweak is off'); return; }
  if (!ensurePhotosUI()) { say('nophotosui', 'picker: PhotosUI is not in SpringBoard'); return; }
  log('picker: PhotosUI is there');
  const d = ownDelegate() || delegateFor(); if (!d) { say('nodelegate', 'picker: no class could act as the delegate'); return; }
  log('picker: delegate is', clsName(d));
  if (!ownDelegateClass && !installEcho()) say('noecho', 'picker: the choice cannot be read back');
  let picker = null;
  try {
    let cfg = null;
    if (ensurePhotos()) {
      try { log('picker: Photos access', Number(cls('PHPhotoLibrary').authorizationStatus())); } catch (e) { log('picker: Photos access:', err(e)); }
      try {
        const lib = cls('PHPhotoLibrary').sharedPhotoLibrary();
        if (lib) cfg = cls('PHPickerConfiguration').alloc().initWithPhotoLibrary_(lib);
        if (cfg) log('picker: configured with the Photos library (asset identifiers)');
      } catch (e) { log('picker: Photos library configuration:', err(e)); }
    }
    if (!cfg) cfg = cls('PHPickerConfiguration').alloc().init();
    try { cfg.setSelectionLimit_(1); } catch (e) { log('picker: selection limit:', err(e)); }
    try { cfg.setFilter_(cls('PHPickerFilter').videosFilter()); } catch (e) { log('picker: video filter:', err(e)); }
    picker = cls('PHPickerViewController').alloc().initWithConfiguration_(cfg);
  } catch (e) { say('pickercfg', 'picker: configuration:', err(e)); return; }
  if (!picker) { say('pickernil', 'picker: it could not be made'); return; }
  try { picker.setDelegate_(d); } catch (e) { say('pickerset', 'picker: setDelegate:', err(e)); return; }
  const host = pickerHost(); if (!host) { say('nohost', 'picker: no view controller to show it from'); return; }
  pickerObj = picker; pickerUp = true;
  log('picker: opening');
  try { host.presentViewController_animated_completion_(picker, true, null); log('picker: shown'); }
  catch (e) { pickerUp = false; say('present', 'picker: present:', err(e)); }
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
  const wins = windowList();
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
  log('tree video:', savedVideoPath() || 'none');
}

// ---------------- apply ----------------
function ensureAV() {
  if (cls('AVPlayer') && cls('AVPlayerLayer')) return true;
  try { cls('NSBundle').bundleWithPath_('/System/Library/Frameworks/AVFoundation.framework').load(); } catch (e) { say('avload', 'AVFoundation:', err(e)); }
  return !!(cls('AVPlayer') && cls('AVPlayerLayer'));
}
function apply() {
  if (!on) { teardown(); return; }
  const video = savedVideoPath();
  if (!video) {
    if (!pickerUp && !autoPickerDone) { autoPickerDone = true; presentPicker(); }
    say('novideo', 'no video yet: pick one in the photos picker');
    teardown();
    return;
  }
  if (!ensureAV()) {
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
        try { s.layer.setPlayer_(s.player); } catch (e) { say('setplayer', 'setPlayer:', err(e)); }
      }
    }
    fitSlot(s);
    const dim = Math.max(0, Math.min(80, Number(pref('dim') || 0))) / 100;
    if (dim !== s.dimValue) {
      s.dimValue = dim;
      try { s.dim.setAlpha_(dim); } catch (e) { }
    }
    const fit = String(pref('fit') || FIT) === FIT ? 'AVLayerVideoGravityResizeAspect' : 'AVLayerVideoGravityResizeAspectFill';
    if (fit !== s.fit) {
      s.fit = fit;
      try { s.layer.setVideoGravity_(fit); } catch (e) { say('gravity', 'setVideoGravity:', err(e)); }
    }
    if (s.player) { try { s.player.play(); } catch (e) { } }
  }
}

// the video loops: just before the end it goes back to the start
every(0.25, () => {
  if (!on) return;
  for (const s of slots) {
    fitSlot(s);          // a turn of the display must not wait for the next 3-second pass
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
    } catch (e) { say('tick', 'loop:', err(e)); }
  }
});

rechooseWas = !!pref('rechoose');
apply();
every(3, apply);
onPrefs(() => {
  autoPickerDone = false;
  const rc = !!pref('rechoose');
  log('settings changed');
  if (rc && !rechooseWas) presentPicker();
  rechooseWas = rc;
  apply();
});
onSwitch(state => { on = state; apply(); });
