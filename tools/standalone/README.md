# Standalone font subsets

These files feed `tools/build-standalone.mjs` (the single-file `Echos-standalone.html` build):

| File | Source | Contents |
| --- | --- | --- |
| `NotoSansSC-VF.gb2312.woff2` | `assets/fonts/NotoSansSC-VF.ttf` | WOFF2 subset: current UI/seed/script characters + all GB2312 characters (7,559 code points incl. ASCII) |
| `NotoSerifSC-VF.gb2312.woff2` | `assets/fonts/NotoSerifSC-VF.ttf` | same character set, serif family |
| `charset.txt` | — | the exact character set used for both subsets (UTF-8) |

The regular multi-file app keeps using the full TTF fonts from `assets/fonts/`. The
single-file build uses these subsets instead to stay in the ~35–40 MB range (the two
full CJK fonts alone are ~41 MB). Characters outside the subset (e.g. rare CJK
characters from dynamic NetEase search results) simply fall back to the next font
in the CSS stack, so the app stays readable; the build also prints a warning if
any static character in the built page is missing from `charset.txt`.

Generated with `fontTools` 4.69.1 + `brotli` 1.2.1 (`fontTools.subset`, WOFF2,
layout features and name records kept, variable axes retained). To regenerate:

1. Collect all characters from `index.html`, `styles.css`, `palette.js`, `core.js`,
   `app.js`, the data files and `server.mjs`, add printable ASCII and GB2312.
2. Run `fontTools.subset <source.ttf> --text-file=charset.txt --flavor=woff2 --layout-features='*' --name-IDs='*' --name-languages='*' --output-file=<target.woff2>`.
3. Run `node tools/build-standalone.mjs` to rebuild `Echos-standalone.html`.
