import Fastify from 'fastify';

const app = Fastify();

app.all('*', async (request) => ({
  ok: true,
  method: request.method,
  url: request.url,
  proxied: request.headers['x-openclosed-proxied'] === '1'
}));

await app.listen({ port: 3000, host: '127.0.0.1' });
console.log('fake backend listening on http://127.0.0.1:3000');
