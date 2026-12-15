import * as SecureStore from 'expo-secure-store';
import { ActiveBarathonData } from '../types/activeBarathon.types';
import {
  advanceBarathonNextStep,
  completeBarathonStop,
  stopBarathon,
} from './activeBarathon.service';

const CACHED_BARATHON_KEY = 'pubrush_cached_active_barathon';
const OFFLINE_QUEUE_KEY = 'pubrush_offline_actions_queue';

export type OfflineAction =
  | {
      id: string;
      type: 'ADVANCE_STEP';
      barathonId: number;
      timestamp: number;
    }
  | {
      id: string;
      type: 'COMPLETE_STOP';
      barathonId: number;
      stopId: number;
      timestamp: number;
    }
  | {
      id: string;
      type: 'STOP_BARATHON';
      barathonId: number;
      timestamp: number;
    };

// Keep a revocation ordered after any cache write already in flight.
let cachedBarathonWrite: Promise<void> = Promise.resolve();

function updateCachedBarathon(write: () => Promise<void>): Promise<void> {
  const operation = cachedBarathonWrite.then(write);
  cachedBarathonWrite = operation.catch(() => {});
  return operation;
}

/** Stores the active barathon for Mode Sous-sol. */
export async function saveCachedBarathon(barathon: ActiveBarathonData): Promise<void> {
  try {
    const json = JSON.stringify(barathon);
    await updateCachedBarathon(() => SecureStore.setItemAsync(CACHED_BARATHON_KEY, json));
  } catch (error) {
    console.warn('[OfflineSync] Failed to cache barathon locally:', error);
  }
}

/** Retrieves an admitted barathon cached before a network failure. */
export async function getCachedBarathon(): Promise<ActiveBarathonData | null> {
  try {
    await cachedBarathonWrite;
    const json = await SecureStore.getItemAsync(CACHED_BARATHON_KEY);
    return json ? JSON.parse(json) as ActiveBarathonData : null;
  } catch (error) {
    console.warn('[OfflineSync] Failed to retrieve cached barathon locally:', error);
    return null;
  }
}

/** Clears the offline copy on finish, stop or confirmed revocation. */
export async function clearCachedBarathon(barathonId?: number): Promise<void> {
  try {
    await updateCachedBarathon(async () => {
      if (barathonId !== undefined) {
        const json = await SecureStore.getItemAsync(CACHED_BARATHON_KEY);
        if (!json || JSON.parse(json).id !== barathonId) return;
      }
      await SecureStore.deleteItemAsync(CACHED_BARATHON_KEY);
    });
  } catch (error) {
    console.warn('[OfflineSync] Failed to clear cached barathon:', error);
  }
}

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type OfflineActionPayload = DistributiveOmit<OfflineAction, 'id' | 'timestamp'>;

/**
 * Adds an action to the offline queue when cellular network is unavailable.
 */
export async function queueOfflineAction(
  action: OfflineActionPayload
): Promise<OfflineAction> {
  const fullAction: OfflineAction = {
    ...action,
    id: `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: Date.now(),
  } as OfflineAction;

  try {
    const currentQueue = await getOfflineActionsQueue();
    currentQueue.push(fullAction);
    await SecureStore.setItemAsync(OFFLINE_QUEUE_KEY, JSON.stringify(currentQueue));
    console.log('[OfflineSync] Action queued for offline sync:', fullAction.type);
  } catch (error) {
    console.warn('[OfflineSync] Failed to queue offline action:', error);
  }

  return fullAction;
}

/**
 * Retrieves pending offline actions.
 */
export async function getOfflineActionsQueue(): Promise<OfflineAction[]> {
  try {
    const json = await SecureStore.getItemAsync(OFFLINE_QUEUE_KEY);
    if (!json) return [];
    return JSON.parse(json) as OfflineAction[];
  } catch {
    return [];
  }
}

/**
 * Flushes and executes all pending offline actions when connection is restored.
 */
export async function flushOfflineActionsQueue(): Promise<number> {
  const queue = await getOfflineActionsQueue();
  if (queue.length === 0) return 0;

  console.log(`[OfflineSync] Flushing ${queue.length} offline actions to server...`);
  const remaining: OfflineAction[] = [];
  let successCount = 0;

  for (const action of queue) {
    try {
      if (action.type === 'ADVANCE_STEP') {
        await advanceBarathonNextStep(action.barathonId);
      } else if (action.type === 'COMPLETE_STOP') {
        await completeBarathonStop(action.barathonId, action.stopId);
      } else if (action.type === 'STOP_BARATHON') {
        await stopBarathon(action.barathonId);
      }
      successCount++;
    } catch (error) {
      console.warn(`[OfflineSync] Failed to replay action ${action.id}, keeping in queue:`, error);
      remaining.push(action);
    }
  }

  try {
    if (remaining.length === 0) {
      await SecureStore.deleteItemAsync(OFFLINE_QUEUE_KEY);
    } else {
      await SecureStore.setItemAsync(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
    }
  } catch (err) {
    console.warn('[OfflineSync] Error updating offline queue:', err);
  }

  return successCount;
}
