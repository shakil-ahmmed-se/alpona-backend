import type { Product } from '../../db/database.types';

export const collectionRules = [
  { id: 'eid', en: 'Eid Edit', bn: 'ঈদ কালেকশন', terms: ['eid', 'ঈদ'] },
  {
    id: 'boishakh',
    en: 'Boishakh Edit',
    bn: 'বৈশাখ কালেকশন',
    terms: ['boishakh', 'baishakh', 'বৈশাখ'],
  },
  {
    id: 'wedding',
    en: 'Wedding Wear',
    bn: 'বিয়ের পোশাক',
    terms: ['wedding', 'বিয়ে'],
  },
  {
    id: 'office',
    en: 'Office Wear',
    bn: 'অফিসের পোশাক',
    terms: ['office', 'formal', 'অফিস'],
  },
  { id: 'cotton', en: 'Cotton', bn: 'সুতি', terms: ['cotton', 'সুতি'] },
  { id: 'silk', en: 'Silk', bn: 'সিল্ক', terms: ['silk', 'সিল্ক'] },
  {
    id: 'winter',
    en: 'Winter Layers',
    bn: 'শীতের পোশাক',
    terms: ['winter', 'শীত'],
  },
];

export function buildCollections(products: Product[]) {
  return collectionRules
    .map(({ id, en, bn, terms }) => ({
      id,
      en,
      bn,
      productIds: products
        .filter(
          (p) =>
            p.isActive &&
            [p.nameEn, p.nameBn, p.fabric ?? '', ...(p.tags ?? [])].some(
              (value) =>
                terms.some((term) =>
                  String(value).toLowerCase().includes(term),
                ),
            ),
        )
        .slice(0, 8)
        .map((p) => p.id),
    }))
    .filter((c) => c.productIds.length > 0);
}
