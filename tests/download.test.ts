import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { download } from '../src/ai/download'

const body = randomBytes(3_000_000)
const sha256 = createHash('sha256').update(body).digest('hex')
const ranges: (string | undefined)[] = []
let server: Server
let url = ''
let cut = 0

beforeAll(async () => {
  server = createServer((req, res) => {
    ranges.push(req.headers.range)
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    res.writeHead(from ? 206 : 200, { 'content-length': body.length - from })
    if (cut-- > 0) res.write(body.subarray(from, from + 1_000_000), () => setTimeout(() => res.destroy(), 50))
    else res.end(body.subarray(from))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})
afterAll(() => void server.close())

const place = () => join(mkdtempSync(join(tmpdir(), 'download-')), '모델.gguf')
const signal = new AbortController().signal

it('두 번 끊겨도 이어받아 완성한다', async () => {
  cut = 2
  ranges.length = 0
  const target = place()
  await download({ url, target, size: body.length, sha256 }, () => undefined, signal, 10)
  expect(readFileSync(target).equals(body)).toBe(true)
  expect(ranges).toHaveLength(3)
  expect(ranges[2]).toMatch(/^bytes=[1-9]/)
  expect(existsSync(`${target}.download`)).toBe(false)
})

it('손상된 파일은 설치하지 않고 지운다', async () => {
  const target = place()
  writeFileSync(`${target}.download`, Buffer.alloc(1_000_000))
  await expect(download({ url, target, size: body.length, sha256 }, () => undefined, signal, 10)).rejects.toThrow('손상')
  expect(existsSync(target) || existsSync(`${target}.download`)).toBe(false)
})

it('연결할 수 없으면 USB 설치를 안내한다', async () => {
  await expect(download({ url: 'http://127.0.0.1:1/', target: place(), size: 10, sha256 }, () => undefined, signal, 1)).rejects.toThrow('USB')
})
