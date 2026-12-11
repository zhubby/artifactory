<!--
[INPUT]: 固定版本的字体、界面组件和终端依赖许可。
[OUTPUT]: 提供随控制台分发的版权和许可声明。
[POS]: Web 依赖的第三方归属入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# Third-party typography and UI

Artifactory uses Xiaomi's MiSans variable font for Simplified Chinese and Latin text. The
official WOFF2 files are embedded in the application. The license accompanies
them in `public/fonts/MiSans-License.txt`.
[Simplified Chinese webfont](https://cdn-font.hyperos.mi.com/font/css?family=MiSans_VF:VF:Chinese_Simplify&display=swap)
· [Latin webfont](https://cdn-font.hyperos.mi.com/font/css?family=MiSans_VF:VF:Latin&display=swap)
· [License](https://hyperos.mi.com/font/download) · [FAQ](https://hyperos.mi.com/font/faq)

Artifactory bundles ParaType's original PT Mono Regular. The SIL Open Font
License 1.1 accompanies the font in `public/fonts/PTMono-OFL.txt`.
[Source font and license](https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/ptmono)

The interface uses Radix UI (MIT), Tailwind CSS (MIT), and Lucide (ISC).
Dashboard charts use Recharts 3.11.1 (MIT) and react-is (MIT).
Markdown previews use react-markdown 10.1.0 (MIT) and remark-gfm 4.0.1 (MIT).
Package versions and dependency licenses are recorded by npm in
`package-lock.json` and the installed packages.

Build platform and model provider logos are bundled from [Simple Icons 11.15.0](https://github.com/simple-icons/simple-icons/tree/11.15.0)
under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

## MIT-licensed components

Shared component styles follow [shadcn/ui](https://github.com/shadcn-ui/ui) (MIT).
Device terminals use xterm.js 6.0.0 and its Fit addon 0.11.0.

Copyright (c) 2023 shadcn
Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)
Copyright (c) 2019, The xterm.js authors (Fit addon)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## React Bits

The device terminal adapts the pointer-tracking edge of [SpotlightCard](https://github.com/DavidHDev/react-bits/blob/9d9c687dc4f55b23539aa5417b703078047efa74/src/ts-tailwind/Components/SpotlightCard/SpotlightCard.tsx) by David Haz. The adaptation uses local pointer events, theme colors and the system motion preference.

The public homepage uses [Neon Glyphs](https://github.com/DavidHDev/react-bits/blob/c58b18c20c0ef0e22a22b01fec3ae2ff59f5d5e3/src/ts-default/Backgrounds/NeonGlyphs/NeonGlyphs.tsx) by David Haz. It uses a grayscale palette and scopes the canvas styles to the homepage.

MIT + Commons Clause License Condition v1.0

Copyright (c) 2026 David Haz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, and distribute the Software **as part of an application, website, or product**, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

## Commons Clause Restriction

You may use this Software, including for any commercial purpose, **so long as you do not sell, sublicense, or redistribute the components themselves-whether alone, in a bundle, or as a ported version.**

The same restriction covers the React Bits tools (Background Studio, Texture Lab, Shape Magic, Center Stage, Sound Lab and any tools added later) and the sounds in the sound library. **You may not sell, sublicense, or redistribute the tools or the sounds themselves, or offer the tools or a substantially similar copy of them as a hosted service-whether alone, in a bundle, or as a ported version.**

What you make with the tools is yours to use. You can use exported code, images, videos, and audio files in any personal or commercial application, website, or product, including paid ones. **You may not sell or redistribute the exports on their own, either individually or as the product itself, such as a sound, texture, background, or template pack.**

## No Warranty

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
