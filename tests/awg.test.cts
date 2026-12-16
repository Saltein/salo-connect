import test from "node:test";
import assert from "node:assert/strict";
import { parseAwg } from "../electron/awg.cjs";
import { buildConfig } from "../electron/config.cjs";
import { publicProfile } from "../electron/subscription.cjs";
const privateKey = Buffer.alloc(32, 1).toString("base64");
const config = `[Interface]
PrivateKey = ${privateKey}
Address = 10.1.1.2/32
DNS = 10.1.1.1
S3 = 61
S4 = 15
H1 = 50-100
I1 = <b 0xaaff>
I2 =
[Peer]
PublicKey = ${Buffer.alloc(32,2).toString("base64")}
Endpoint = [2001:db8::1]:51820
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 25`;
test("Amnezia import preserves endpoint parameters and isolates secrets from the renderer", () => {
  const p = parseAwg(config,"demo");
  const c = buildConfig({profiles:[p],selectedId:p.id,controller:"127.0.0.1:12345",secret:"test"});
  assert.equal(p.outbound.s3,61);
  assert.equal(p.outbound.h1,"50-100");
  assert.equal(p.outbound.i1,"<b 0xaaff>");
  assert.equal(c.endpoints[0].tag,c.route.final);
  assert.equal(c.dns.servers[1].server,"10.1.1.1");
  assert.equal(c.dns.servers[1].detour,c.route.final);
  assert.ok(!JSON.stringify(publicProfile(p)).includes(privateKey));
  assert.equal(p.id,parseAwg(config.replaceAll("\n","\r\n"),"copy").id);
});
test("unsupported hooks, additional peers and invalid routes fail import", () => {
  for (const bad of [config+"\n[Peer]",config.replace("[Peer]","PostUp = stuff\n[Peer]"),config.replace("::/0","::/129")]) assert.throws(()=>parseAwg(bad,"test"));
});
