<!--
[INPUT]: 固定版本的字体、界面组件和终端依赖许可。
[OUTPUT]: 提供随控制台分发的版权和许可声明。
[POS]: Web 依赖的第三方归属入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# Third-party typography and UI

Artifactory bundles the official Leon Sans 2.0 variable webfont from commit
`3e3123e0fcdd3f1562ae63d9f03787efc04e0aad`. The upstream SIL Open Font License
1.1 accompanies the font in `public/fonts/LeonSans-OFL.txt`.
[Upstream source](https://github.com/cmiscm/leonsansfont/tree/3e3123e0fcdd3f1562ae63d9f03787efc04e0aad)

Artifactory uses Xiaomi's MiSans variable font for Simplified Chinese. The
official WOFF2 files are embedded in the application. The license accompanies
them in `public/fonts/MiSans-License.txt`.
[Official webfont](https://cdn-font.hyperos.mi.com/font/css?family=MiSans_VF:VF:Chinese_Simplify&display=swap)
· [License](https://hyperos.mi.com/font/download) · [FAQ](https://hyperos.mi.com/font/faq)

Artifactory bundles ParaType's original PT Mono Regular. The SIL Open Font
License 1.1 accompanies the font in `public/fonts/PTMono-OFL.txt`.
[Source font and license](https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/ptmono)

The interface uses Radix UI (MIT), Tailwind CSS (MIT), and Lucide (ISC).
Dashboard charts use Recharts 3.11.1 (MIT) and react-is (MIT).
Markdown previews use react-markdown 10.1.0 (MIT) and remark-gfm 4.0.1 (MIT).
Package versions and dependency licenses are recorded by npm in
`package-lock.json` and the installed packages.

Build platform logos are bundled from [Simple Icons 11.15.0](https://github.com/simple-icons/simple-icons/tree/11.15.0)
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

The November 15 redesign removed the adapted React Bits components and GSAP.
Their source and assets are no longer included in the application bundle.
