// 쉼표 아이콘 PNG 생성. 원본은 public/icons 의 SVG 두 개이고, 그림을 바꿀 때는 SVG 만 고친 뒤 이 스크립트를 돌린다.
// - icon-master.svg: 모서리를 깎지 않은 정사각형(iOS·Android 가 깎는다). 쉼표가 안전 영역(80%) 안이라 maskable 도 같은 그림.
// - favicon-master.svg: 탭 크기용. 쉼표를 더 크게 두고 모서리를 둥글게 깎아 바깥은 투명.
// PNG 를 다시 만들면 index.html 과 manifest.webmanifest 의 ?v= 값도 함께 올린다.
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';

const pub = resolve(import.meta.dirname, '..', 'public');
const icon = readFileSync(resolve(pub, 'icons/icon-master.svg'), 'utf8');
const favicon = readFileSync(resolve(pub, 'icons/favicon-master.svg'), 'utf8');

const targets = [
  { path: 'favicon-16.png', size: 16, svg: favicon },
  { path: 'favicon-32.png', size: 32, svg: favicon },
  { path: 'icons/icon-180.png', size: 180, svg: icon },
  { path: 'icons/icon-192.png', size: 192, svg: icon },
  { path: 'icons/icon-512.png', size: 512, svg: icon },
  { path: 'icons/icon-512-maskable.png', size: 512, svg: icon },
];

const browser = await chromium.launch();
try {
  for (const { path, size, svg } of targets) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    );
    const buf = await page.screenshot({ type: 'png', omitBackground: true });
    writeFileSync(resolve(pub, path), buf);
    console.log(`wrote ${path} (${size}×${size}) — ${buf.length} bytes`);
    await page.close();
  }
} finally {
  await browser.close();
}
