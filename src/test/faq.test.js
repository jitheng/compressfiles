import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const PUBLIC_DIR = join(__dirname, '..', '..', 'public')
const guidePages = readdirSync(PUBLIC_DIR)
  .map((name) => join(PUBLIC_DIR, name, 'index.html'))
  .filter((file) => existsSync(file))

const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

function schemaFaq(html) {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1]))
    .filter((d) => d['@type'] === 'FAQPage')
  expect(blocks).toHaveLength(1)
  return blocks[0].mainEntity.map((q) => [q.name, q.acceptedAnswer.text])
}

function visibleFaq(html) {
  const section = html.match(/<section class="faq" id="faq">([\s\S]*?)<\/section>/)
  expect(section).not.toBeNull()
  return [...section[1].matchAll(/<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/g)]
    .map((m) => [decode(m[1]), decode(m[2])])
}

describe('guide page FAQs', () => {
  it.each(guidePages)('%s shows the same FAQ that its schema describes', (file) => {
    const html = readFileSync(file, 'utf8')
    const schema = schemaFaq(html)
    expect(schema.length).toBeGreaterThanOrEqual(4)
    // Google only honours FAQ markup for questions visible on the page
    expect(visibleFaq(html)).toEqual(schema)
    expect(html.match(/Frequently asked questions/g)).toHaveLength(1)
  })

  it('never repeats a question across guide pages', () => {
    const questions = guidePages.flatMap((file) => schemaFaq(readFileSync(file, 'utf8')).map(([q]) => q))
    expect(new Set(questions).size).toBe(questions.length)
  })

  it.each(guidePages)('%s does not make claims the PDF compressor contradicts', (file) => {
    // api/compress.js re-encodes only embedded images, so text and links survive,
    // but any change to a signed PDF invalidates its signature
    const html = readFileSync(file, 'utf8')
    expect(html).not.toMatch(/digital signatures, and document structure are preserved|document integrity maintained|saves each page as an image|pages are saved as images/i)
  })
})
