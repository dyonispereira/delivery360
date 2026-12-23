import { lookup } from 'node:dns';
import { readFile } from 'node:fs/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { resolve, sep } from 'node:path';
import type { PrismaService } from '../prisma/prisma.service';
import { MAX_UPLOAD_BYTES, sniffImage } from '../uploads/uploads.service';

const TIMEOUT_MS = 5_000;
/** Fotos do próprio site (/vitrine/...), usadas pelas lojas modelo. */
const WEB_PUBLIC = resolve(__dirname, '..', '..', '..', 'web', 'public');

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) PRIVATE.addSubnet(net, bits, 'ipv4');

/** Só endereço público IPv4: o link da logo é digitado pela loja e não pode alcançar a rede interna do servidor. */
export const isPublicAddress = (ip: string) => isIP(ip) === 4 && !PRIVATE.check(ip, 'ipv4');

/** Baixa a imagem de um link https externo. Sem redirecionamento; o endereço é conferido na própria conexão. */
function download(url: URL): Promise<Buffer | null> {
  return new Promise((done) => {
    const req = get(url, {
      family: 4,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      lookup: (host, _opts, cb) =>
        lookup(host, { family: 4 }, (err, address) => {
          if (!err && !isPublicAddress(address)) return cb(new Error('Endereço interno.'), '', 4);
          return (_opts as { all?: boolean }).all ? (cb as unknown as (e: Error | null, a: unknown) => void)(err, [{ address, family: 4 }]) : cb(err, address, 4);
        }),
    }, (res) => {
      if (res.statusCode !== 200) {
        res.destroy();
        return done(null);
      }
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_UPLOAD_BYTES) {
          res.destroy();
          done(null);
        } else parts.push(c);
      });
      res.on('end', () => done(Buffer.concat(parts)));
      res.on('error', () => done(null));
    });
    req.on('error', () => done(null));
  });
}

/** Bytes da logo da loja (foto enviada, arquivo do site ou link externo). Qualquer problema = null: a imagem sai com as iniciais. */
export async function storeLogoBytes(prisma: Pick<PrismaService, 'upload'>, logoUrl: string | null | undefined): Promise<Buffer | null> {
  if (!logoUrl) return null;
  try {
    let bytes: Buffer | null = null;
    const upload = /\/public\/uploads\/([0-9a-f-]{36})$/i.exec(logoUrl)?.[1];
    if (upload) {
      const up = await prisma.upload.findUnique({ where: { id: upload }, select: { bytes: true } });
      bytes = up && Buffer.from(up.bytes);
    } else if (logoUrl.startsWith('/')) {
      const file = resolve(WEB_PUBLIC, `.${logoUrl}`);
      if (!file.startsWith(WEB_PUBLIC + sep)) return null;
      bytes = await readFile(file);
    } else {
      const url = new URL(logoUrl);
      // Link com IP direto não passa pela conferência do endereço: recusa.
      if (url.protocol !== 'https:' || isIP(url.hostname.replace(/^\[|\]$/g, ''))) return null;
      bytes = await download(url);
    }
    return bytes && sniffImage(bytes) ? bytes : null;
  } catch {
    return null;
  }
}
