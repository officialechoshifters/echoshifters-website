// End-to-end check: sign up a member via the site's own Clerk modal, then read
// what the Articles page actually renders. The test user is deleted afterwards
// by clean-test-user.mjs.
const email = `qa.${Date.now()}@example.com`
const password = 'Qa!' + Math.random().toString(36).slice(2, 12) + 'Aa1'
console.log('credentials:', email, password)

export default async function run(page) {
  const gated = []
  page.on('response', (r) => { if (r.url().includes('/content/')) gated.push(`${r.status()} ${r.url()}`) })

  await page.goto('https://echoshifters.com/#page/articles', { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2000)

  // Open the members area and take the sign-up form.
  await page.getByRole('button', { name: /members|sign in to the journal|create a free account/i }).first().click().catch(() => { })
  await page.waitForTimeout(3000)

  const emailInput = page.locator('input[type="email"], input[name="emailAddress"], input[name="identifier"]').first()
  await emailInput.waitFor({ timeout: 20000 })
  await emailInput.fill(email)
  await page.waitForTimeout(500)

  const pw = page.locator('input[type="password"]').first()
  if (await pw.count()) {
    await pw.fill(password)
  } else {
    await page.keyboard.press('Enter')
    await page.waitForTimeout(2500)
    await page.locator('input[type="password"]').first().fill(password)
  }
  await page.keyboard.press('Enter')
  await page.waitForTimeout(8000)

  await page.goto('https://echoshifters.com/#page/articles', { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(6000)

  const info = await page.evaluate(() => ({
    heading: document.querySelector('main h1')?.innerText?.replace(/\s+/g, ' '),
    cards: document.querySelectorAll('[data-article-id]').length,
    firstHrefs: [...document.querySelectorAll('[data-article-id]')].slice(0, 3).map((a) => a.getAttribute('href')),
    mainText: (document.querySelector('main')?.innerText || '').slice(0, 240).replace(/\s+/g, ' '),
  }))
  await page.screenshot({ path: '_qa-articles.png' })
  return { email, info, gated: [...new Set(gated)], screenshot: '_qa-articles.png' }
}
