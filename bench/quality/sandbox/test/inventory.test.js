import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findItem, isLowStock, reserve } from '../src/inventory.js'

const items = [{ sku: 'SKU-0001', name: 'mini lamp', category: 'lighting', price: 1299, stock: 4 }]

test('finds and reserves', () => {
  assert.equal(findItem(items, 'SKU-0001').stock, 4)
  assert.equal(reserve(items[0], 3).stock, 1)
  assert.equal(isLowStock(items[0]), true)
})
