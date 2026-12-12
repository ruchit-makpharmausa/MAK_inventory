export function isFinishedGoodsType(value) {
  const name = String(value || '').trim().toLowerCase();
  return name === 'finished goods' || name === 'finished product';
}

export const packagingTypes = ['Bulk', 'Sleeve', 'Label', 'IFC', 'Shipper'];

export function packagingType(value) {
  const name = String(value || '').trim().toLowerCase().replace(/s$/, '');
  return packagingTypes.find((type) => type.toLowerCase() === name);
}

export function isPackagingComponent(value) {
  return Boolean(packagingType(value));
}
