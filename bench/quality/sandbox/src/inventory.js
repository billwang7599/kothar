// Inventory: items are { sku, name, category, price, stock }.
export function findItem(items, sku) {
  return items.find((item) => item.sku === sku)
}

export function reserve(item, qty) {
  if (qty <= 0) throw new Error('qty must be positive')
  if (item.stock < qty) throw new Error(`not enough stock for ${item.sku}`)
  return { ...item, stock: item.stock - qty }
}

export function isLowStock(item, threshold = 5) {
  return item.stock <= threshold
}
