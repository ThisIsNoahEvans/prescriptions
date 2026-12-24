import type { DeliveryEvent } from './deliveryLog';

/** One prescription in a pharmacy delivery that covers several. */
export interface BatchDelivery {
  prescriptionId: string;
  /** Kept so the item can be named even if the prescription is deleted meanwhile. */
  name: string;
  /** Its event ID is fixed for the life of the batch, so retries are idempotent. */
  event: DeliveryEvent;
  saved: boolean;
}

/**
 * Saves every item not yet saved, each as its own write, and returns the items
 * with their new state. One failure does not stop the others. Saved items are
 * never sent again, and a failed one is retried with the same event, which
 * stores one entry even if the first write reached the server.
 */
export async function saveDeliveryBatch(
  items: BatchDelivery[],
  save: (prescriptionId: string, event: DeliveryEvent) => Promise<void>,
  onFailure: (error: unknown) => void = () => {}
): Promise<BatchDelivery[]> {
  return Promise.all(
    items.map(async (item) => {
      if (item.saved) return item;
      try {
        await save(item.prescriptionId, item.event);
        return { ...item, saved: true };
      } catch (error) {
        onFailure(error);
        return item;
      }
    })
  );
}
