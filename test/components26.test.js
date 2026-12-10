/* eslint-env mocha */
const assert = require('node:assert/strict')
const registry = require('prismarine-registry')('26.4')
const Item = require('../')(registry)
const vectors = require('./components26.json')

function stack (components, removeComponents = []) {
  return Item.fromNotch({ itemId: 1, itemCount: 1, components, removeComponents })
}

describe('26.4 item component patches', () => {
  // Expected signed CRC32Cs come from TypedDataComponent.encodeValue with
  // RegistryOps over HashOps.CRC32C_INSTANCE in the official 26.4 server.
  for (const [i, { component, hash }] of vectors.entries()) {
    it(`matches vanilla for ${component.type} (vector ${i + 1})`, () => {
      assert.deepEqual(Item.toHashedNotch(stack([component])).components, [{ type: component.type, hash }])
    })
  }

  it('uses the connected server registry order for datapack entries', () => {
    const custom = require('prismarine-registry')('26.4')
    const CustomItem = require('../')(custom)
    custom.serverRegistryEntries = { 'minecraft:block_transformer': [{ key: 'pack:custom' }] }
    const stack = CustomItem.fromNotch({ itemId: 1, itemCount: 1, components: [{ type: 'block_transformer', data: 0 }], removeComponents: [] })
    assert.equal(CustomItem.toHashedNotch(stack).components[0].hash, require('../lib/hashedSlot').hash('pack:custom', 'string'))
  })

  it('compares added and removed component patches regardless of entry order', () => {
    const a = { type: 'damage', data: 1 }
    const b = { type: 'waxed' }
    assert.ok(Item.equal(stack([a, b]), stack([b, a])))
    assert.ok(!Item.equal(stack([a]), stack([{ ...a, data: 2 }])))
    assert.ok(!Item.equal(stack([]), stack([], [{ type: 'waxed' }])))
    assert.ok(Item.equal(stack([a]), stack([]), true, false))
  })
})
