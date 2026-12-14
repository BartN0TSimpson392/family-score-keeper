import Purchases, { type PurchasesPackage } from 'react-native-purchases';
import { Platform } from 'react-native';

/**
 * In-app purchases through RevenueCat, which checks Apple's receipts and tells our server who has paid
 * (see revenueCatWebhook in functions/src/index.ts). The app never grants anything itself: it asks to buy, and the
 * family document's `premium` and `seats` fields change when the server hears back.
 *
 * Set EXPO_PUBLIC_REVENUECAT_IOS_KEY (the "public app-specific API key" from RevenueCat) to turn this on. Without it
 * every function here quietly does nothing, so the app builds and runs before the store accounts exist.
 *
 * Products to create in App Store Connect and attach to RevenueCat's "default" offering:
 *   family_pass   non-consumable   keeps every saved game
 *   seat_pack_8   consumable       adds 8 members, can be bought again and again
 */
export const PRODUCT_FAMILY_PASS = 'family_pass';
export const PRODUCT_SEAT_PACK = 'seat_pack_8';

const KEY = process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY ?? '';
let configured = false;

export const purchasesAvailable = () => Platform.OS === 'ios' && KEY.length > 0;

/** Tells RevenueCat which family is buying. Purchases belong to the family, not the phone. */
export async function startPurchases(familyId: string): Promise<void> {
  if (!purchasesAvailable()) return;
  if (!configured) {
    Purchases.configure({ apiKey: KEY, appUserID: familyId });
    configured = true;
  } else {
    await Purchases.logIn(familyId);
  }
}

export type Offer = { id: string; title: string; price: string; pkg: PurchasesPackage };

/** What can be bought right now, with the price Apple shows for this country. */
export async function loadOffers(): Promise<Offer[]> {
  if (!purchasesAvailable() || !configured) return [];
  const offerings = await Purchases.getOfferings();
  return (offerings.current?.availablePackages ?? []).map((pkg) => ({
    id: pkg.product.identifier,
    title: pkg.product.title,
    price: pkg.product.priceString,
    pkg,
  }));
}

export type BuyResult = 'bought' | 'cancelled';

export async function buy(offer: Offer): Promise<BuyResult> {
  try {
    await Purchases.purchasePackage(offer.pkg);
    return 'bought';
  } catch (e) {
    if ((e as { userCancelled?: boolean })?.userCancelled) return 'cancelled';
    throw e;
  }
}

/** Apple requires this button. It re-sends the family's earlier purchases to the server. */
export async function restore(): Promise<void> {
  if (!purchasesAvailable() || !configured) return;
  await Purchases.restorePurchases();
}
