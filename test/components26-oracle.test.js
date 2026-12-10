/* eslint-env mocha */
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { gunzipSync } = require('node:zlib')
const protocol = require('minecraft-protocol')
const registry = require('prismarine-registry')('26.4')
const Item = require('../')(registry)

// Each row contains the official TypedDataComponent stream bytes and signed
// encodeValue(RegistryOps over HashOps.CRC32C_INSTANCE) result. Item lists
// index those rows in the order returned by the vanilla Item's components().
const { rows, items } = JSON.parse(gunzipSync(readFileSync(require.resolve('./components26-oracle.json.gz'))))
const proto = protocol.createDeserializer({ version: '26.4', state: 'play' }).proto
const vectors = rows.map(([hex, hash]) => {
  const bytes = Buffer.from(hex, 'hex')
  const { value: component, size } = proto.read(bytes, 0, 'SlotComponent', {})
  assert.equal(size, bytes.length)
  return { component, hash }
})

function verify (itemId, vectors, label) {
  const components = vectors.map(v => v.component)
  const item = Item.fromNotch({ itemId, itemCount: 1, components, removeComponents: [] })
  assert.deepEqual(Item.toHashedNotch(item).components, vectors.map(v => ({ type: v.component.type, hash: v.hash })), label)
}

describe('26.4 Mojang component hash oracle', () => {
  it('hashes every original default assignment through the public slot API', function () {
    this.timeout(15000)
    const assignments = Object.values(items).flat()
    assert.equal(assignments.length, 25152)
    assert.equal(new Set(assignments).size, 4002)
    for (const [name, indices] of Object.entries(items)) {
      verify(registry.itemsByName[name.slice(10)].id, indices.map(i => vectors[i]), name)
    }
  })

  it('hashes custom wire variants and covers every persisted component type', () => {
    const defaults = new Set(Object.values(items).flat())
    for (const [i, v] of vectors.entries()) {
      if (!defaults.has(i)) verify(1, [v], v.component.type)
    }
    const covered = new Set(vectors.map(v => v.component.type))
    const all = Object.values(registry.protocol.types.SlotComponentType[1].mappings)
    assert.deepEqual(all.filter(type => !covered.has(type)), ['creative_slot_lock', 'additional_trade_cost', 'map_post_processing'])
  })

  it('uses the live registry order for referenced instruments', () => {
    const custom = require('prismarine-registry')('26.4')
    const CustomItem = require('../')(custom)
    custom.serverRegistryEntries = { 'minecraft:instrument': [{ key: 'pack:first' }, { key: 'pack:second' }] }
    const stack = CustomItem.fromNotch({ itemId: 1, itemCount: 1, components: [{ type: 'instrument', data: { instrumentId: 1 } }], removeComponents: [] })
    assert.equal(CustomItem.toHashedNotch(stack).components[0].hash, require('../lib/hashedSlot').hash('pack:second', 'string'))
    custom.serverRegistryEntries['minecraft:instrument'].reverse()
    assert.equal(CustomItem.toHashedNotch(stack).components[0].hash, require('../lib/hashedSlot').hash('pack:first', 'string'))
  })
})
