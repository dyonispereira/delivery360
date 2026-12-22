// Gera site/case-lobao-burger.pdf a partir da página do case.
// Uso: na raiz do repo, `python3 -m http.server 8090 -d site` em outro terminal e
// depois `node scripts/case-pdf.js`. Precisa do Playwright com o Chromium.
const { chromium } = require('playwright');
const path = require('path');

(async () => {
  const url = process.env.CASE_URL || 'http://localhost:8090/case-lobao-burger.html';
  const out = path.join(__dirname, '..', 'site', 'case-lobao-burger.pdf');
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.pdf({ path: out, format: 'A4', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '8mm', right: '8mm' } });
  await browser.close();
  console.log('PDF gerado em ' + out);
})();
