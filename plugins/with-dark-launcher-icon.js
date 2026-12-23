// Android launcher icon for dark mode: the system picks resources from the -night qualifier while the
// device is in dark theme, so an adaptive icon under mipmap-night-anydpi-v26 replaces Expo's light one
// (qualifier order matters: night before anydpi and the -v26 API level, or aapt rejects the folder).
// Layers come from scripts/gen-icons.ts (assets/images/android-icon-night-*.png); the monochrome layer
// (themed icons) stays Expo's own @mipmap/ic_launcher_monochrome.
const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

const LAYERS = { background: 'android-icon-night-background.png', foreground: 'android-icon-night-foreground.png' };

const xml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_night_background"/>
    <foreground android:drawable="@drawable/ic_launcher_night_foreground"/>
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>
</adaptive-icon>
`;

module.exports = function withDarkLauncherIcon(config) {
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const res = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res');
      // 432 px = the 108 dp adaptive layer at xxxhdpi; lower densities scale it down.
      const drawables = path.join(res, 'drawable-xxxhdpi');
      fs.mkdirSync(drawables, { recursive: true });
      for (const [layer, file] of Object.entries(LAYERS)) {
        fs.copyFileSync(
          path.join(cfg.modRequest.projectRoot, 'assets/images', file),
          path.join(drawables, `ic_launcher_night_${layer}.png`),
        );
      }
      const anydpi = path.join(res, 'mipmap-night-anydpi-v26');
      fs.mkdirSync(anydpi, { recursive: true });
      fs.writeFileSync(path.join(anydpi, 'ic_launcher.xml'), xml);
      fs.writeFileSync(path.join(anydpi, 'ic_launcher_round.xml'), xml);
      return cfg;
    },
  ]);
};
