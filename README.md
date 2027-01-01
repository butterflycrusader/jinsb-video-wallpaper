# Video Wallpaper

A tweak for [jinsb](https://github.com/34306/jinsb) (iOS 27.0 - 27.2.1, iPhone Duo included): a video plays as the
wallpaper, behind the home screen's icons, on the lock screen, or both.

`source/` is the source. The "Build the source" workflow builds it into `public/` (a `repo.json` and a package file per
tweak) and commits that, which is what the app reads.

## Add it to jinsb

1. Open jinsb, go to **Sources**, tap **+** and add this address:

       https://raw.githubusercontent.com/butterflycrusader/jinsb-video-wallpaper/main/public/repo.json

2. Install **Video Wallpaper** from that source and turn it on in the **Tweaks** tab. Tap **Inject** (the tweak runs
   while jinsb is open in the background).
3. In the tweak's settings:
   - **Show the Photos picker**: opens the Apple photos picker again to pick another video. The picker opens by
     itself when no video has been picked yet (videos only); the video you pick is remembered.
   - **Show the video on**: Home Screen (default), Lock Screen, or Home and Lock Screen.
   - **How the video fills the screen**: Fill (crop) or Fit (letterbox).
   - **Darken the video (%)**: a black layer over the video, 0 - 80.
   - **Play the video's sound**: off by default.

## How it works

- **Home Screen**: the video view is put right above SpringBoard's wallpaper view, found as a view near the home
  screen whose class name has `Wallpaper` or `Poster` in it and that covers the screen. When no such view is found,
  the video goes directly behind the home screen (behind the view that holds the icons). It copies the wallpaper's
  bounds, center and rotation, so it stays upright on the Duo's rotated inner screen. One video view and player are
  kept per screen instead of being recreated as SpringBoard is scanned.
- **Lock Screen**: the video goes into SpringBoard's wallpaper window, the window at a negative window level below
  the lock screen's own views (or named `...SecureWindow`), in front of the wallpaper. The window is looked for both
  through the engine's `views()` and through `UIWindow`'s own list, since jinsb 2.6 and later run the script inside
  SpringBoard (the resident engine), where the class method's list can hold plain copies.
- **The photos picker**: the only way a video is chosen. Tapping `Show the Photos picker` in the settings (or the
  first time the tweak runs with no video remembered) shows the Apple photos picker (`PHPickerViewController`,
  videos only). The configuration is made with SpringBoard's `PHPhotoLibrary`, so the picker result carries the
  Photos asset identifier as well as the item provider. With jinsb 2.6 or later the script runs inside SpringBoard
  and makes a small class of its own there; its `picker:didFinishPicking:` is a hook and receives the picker and its
  results as they are. If `newClass` cannot find its zero-return method on this iOS build, the tweak uses the resident
  engine's runtime tools instead: its forwarding capture block is the method's code, and the hook is installed
  before the class is registered. In the older engine, where a script cannot make a delegate class, the delegate is
  an object of a class SpringBoard hardly uses, hooked in `respondsToSelector:`, `methodSignatureForSelector:` and
  `forwardInvocation:`; a script cannot read the arguments of the NSInvocation the picker's choice arrives in, so
  that invocation is sent on, as `-[NSUserDefaults setObject:forKey:]`, to SpringBoard's user defaults, where a hook
  on that method hands its two objects to the script. The picker's own window sits above everything, so it is
  hidden as soon as the picker closes; left up it takes every touch on that display.
- **The picked video**: the picker's `suggestedName` is only a temporary identifier, not the video's file name. The
  tweak resolves the picked Photos asset (`PHAsset`) from the asset identifier and takes its original video file
  path (or a resource's file URL); if no direct path is available, it reads the asset's original file name and finds
  that file in `/var/mobile/Media/DCIM/<number>APPLE/` (the folder SpringBoard itself saves screenshots into). The
  path is kept in SpringBoard's own settings, so it is there after a restart. Videos kept only in iCloud, not on the
  phone, have no local file to play.
- **Loop**: a timer seeks to the start just before the video ends. A script cannot hand a block to SpringBoard, so
  `AVPlayerLooper` and the player's end notification are out.
- **Music**: the player takes SpringBoard's audio session when it starts, so the tweak sets that session's category to
  Playback with `MixWithOthers` (Ambient as a fallback) before the player is made. The video is muted unless the
  sound setting is on, and the Music app keeps playing either way.
- The video keeps decoding until the tweak is switched off or SpringBoard is restarted (a respring). With jinsb 2.6
  or later the script lives in SpringBoard itself, so closing jinsb does not stop it; older engines run the script
  in jinsb, where closing jinsb stops it.

## If the video does not show

Turn on **Log SpringBoard's view tree (for problems)** in the tweak's settings, then open the **Log** tab of jinsb.
The log says:

- what the player is doing (`video ready`, `video failed` with the error, or that `AVPlayer` is not loaded),
- where the video view was placed (`video view home above PBUIWallpaperView`, `behind SBRootFolderView`, ...),
- and the home screen's view tree: window classes with their window levels, then the views with their classes,
  frames and whether they are hidden.

## Licence

`tools/make_source.py` is from [34306/jinsb](https://github.com/34306/jinsb) (GPL-3.0), unchanged.
