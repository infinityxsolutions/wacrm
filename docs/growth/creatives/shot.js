const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  for (const n of ['c1','c6a','c6b']) for (const [f,h] of [['4x5',1350],['9x16',1920]]) {
    const p = await b.newPage({ viewport: { width: 1080, height: h }, deviceScaleFactor: 1 });
    await p.goto('file://' + process.cwd() + `/${n}-${f}.html`);
    await p.waitForTimeout(300);
    const over = await p.evaluate(() => { const w=document.querySelector('.wrap'); return w.scrollHeight - w.clientHeight; });
    await p.screenshot({ path: `${n}-${f}.png` });
    console.log(n, f, 'overflow px:', over);
  }
  await b.close();
})();
