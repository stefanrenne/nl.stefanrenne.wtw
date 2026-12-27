# Icons and images

Every icon and image comes from `scripts/images.mjs`. Don't edit the PNGs or icon SVGs by hand:
change the drawing in the script and run it again.

```bash
npm install --no-save sharp && node scripts/images.mjs
```

`sharp` is not a dependency of the app; install it only for this run. Run
`npm prune` afterwards: a leftover `sharp` is packed into the app (29 MB instead of 0.5 MB), and
`homey app install` then fails with "Missing File". `scripts/` is in
`.homeyignore`.

| File | What it shows |
| --- | --- |
| `assets/icon.svg` | The app icon: a heat-recovery unit (rounded housing) with a fan in it. Homey shows it on the `brandColor` `#00539F`. |
| `assets/images/{small,large,xlarge}.png` (250×175, 500×350, 1000×700) | The App Store images: the same drawing in white on a gradient of the brand colour. |
| `drivers/renovent-excellent/assets/icon.svg` | The device icon: the same drawing. |
| `drivers/renovent-excellent/assets/images/{small,large,xlarge}.png` (75, 500, 1000 square) | The drawing in black on white. |
| `widgets/renovent/preview-{light,dark}.png` (1024 square) | The widget's layout as placeholder bars, with one mode button in the brand colour. |
| `assets/capabilities/*.svg` | Capability icons, drawn by hand in a 24 box. Filled shapes only: Homey fills every shape and ignores strokes. |

The icon's viewBox hugs the drawing with a 2% margin, measured by rendering and trimming, so Homey
draws it as large as it can inside its own badge or tile.

`test/manifest.test.mts` checks the image sizes.
