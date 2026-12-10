/* eslint-env mocha */
const assert = require('node:assert/strict')

describe('item equality with long custom data', () => {
  const registry = require('prismarine-registry')('26.4')
  const Item = require('../')(registry)
  const book = value => Item.fromNotch({
    itemId: registry.itemsByName.enchanted_book.id,
    itemCount: 1,
    components: [{ type: 'custom_data', data: { type: 'compound', value: { id: { type: 'long', value } } } }],
    removeComponents: []
  })
  it('compares full-width longs without converting to JSON or Number', () => {
    assert.equal(Item.equal(book(1n << 54n), book(1n << 54n)), true)
    assert.equal(Item.equal(book(1n << 54n), book((1n << 54n) + 1n)), false)
  })
})
