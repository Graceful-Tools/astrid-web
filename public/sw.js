const CACHE_NAME = 'astrid-v1.0.10';
const STATIC_CACHE_NAME = 'astrid-static-v1.0.10';
const DYNAMIC_CACHE_NAME = 'astrid-dynamic-v1.0.10';

// Import Dexie for IndexedDB access in the service worker.
//
// Self-hosted, NOT from unpkg (task eea00b1b). A service worker runs on every
// page load with access to the cache and to credentialed requests, so anyone
// who can serve that URL — a compromised CDN, a hijacked package, a
// republished version — gets arbitrary code in every user's browser,
// persistently. It also meant script-src had to allow https://unpkg.com, which
// is the whole of npm.
//
// public/vendor/dexie.min.js is copied from node_modules at build time by
// scripts/sync-vendor-assets.mjs, so the version here cannot drift from the
// one package.json pins.
importScripts('/vendor/dexie.min.js');

// Static assets to cache immediately (only files that exist)
const STATIC_ASSETS = [
  '/manifest.json',
  '/icons/icon-72x72.png',
  '/icons/icon-96x96.png',
  '/icons/icon-128x128.png',
  '/icons/icon-144x144.png',
  '/icons/icon-152x152.png',
  '/icons/icon-192x192.png',
  '/icons/maskable-icon-192x192.png',
  '/icons/icon-256x256.png',
  '/icons/icon-384x384.png',
  '/icons/icon-512x512.png',
  '/icons/maskable-icon-512x512.png',
  '/help',
  '/privacy',
  '/terms',
];

// API routes that should be cached
const API_ROUTES = [
  '/api/tasks',
  '/api/lists',
  '/api/auth/session',
];

// Install event - cache static assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE_NAME)
      .then((cache) => {
        // Cache assets individually to avoid failing on missing files
        return Promise.allSettled(
          STATIC_ASSETS.map(asset =>
            cache.add(asset).catch(() => {
              // Silently skip assets that fail to cache
            })
          )
        );
      })
      .then(() => self.skipWaiting())
  );
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames.map((cacheName) => {
            if (cacheName !== STATIC_CACHE_NAME && cacheName !== DYNAMIC_CACHE_NAME) {
              return caches.delete(cacheName);
            }
          })
        );
      })
      .then(() => self.clients.claim())
      .then(() => cacheOpenAppPages())
  );
});

// App pages served network-first with a cached fallback. Lists live at
// /lists/:id; only /list/ was here, so reloading a list offline fell through
// to the network-only branch (AWTD-1417).
function isAppPage(pathname) {
  return pathname === '/' || pathname.startsWith('/list/') || pathname.startsWith('/lists/') || pathname.startsWith('/settings')
}

// The page a person first opens loads before this worker controls it, so
// neither it nor the session it fetched was cached. A reload offline then had
// no page, or a page that found no session and sent the user to sign-in
// (AWTD-1417). Cache what the tabs just claimed are showing, without their
// ?task= query, and the session they run on.
async function cacheOpenAppPages() {
  try {
    const windows = await self.clients.matchAll({ type: 'window' })
    const cache = await caches.open(DYNAMIC_CACHE_NAME)
    const pages = windows
      .map((client) => new URL(client.url))
      .filter((url) => url.origin === self.location.origin && isAppPage(url.pathname))
      .map((url) => url.origin + url.pathname)
    if (pages.length === 0) return
    await Promise.all([...pages, self.location.origin + '/api/auth/session'].map(async (target) => {
      const response = await fetch(target, { credentials: 'include' })
      if (response.ok) await cache.put(target, response)
    }))
  } catch (error) {
    // Best effort: a failure here only means the first offline reload has no page.
  }
}

// Fetch event - serve from cache or network
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET requests
  if (request.method !== 'GET') {
    return;
  }

  // Skip chrome-extension and other non-http requests
  if (!url.protocol.startsWith('http')) {
    return;
  }

  // Skip requests to external domains - let browser handle them directly
  // This prevents CSP issues with external resources like Google profile images
  if (url.origin !== self.location.origin) {
    return;
  }

  // Leave event streams (the live-updates EventSource) to the browser
  // (AWTD-1624). handleApiRequest caches what it fetches, and a stream never
  // ends: the worker kept reading it after the page closed it, holding a
  // connection each, until the page had none left for anything else.
  if ((request.headers.get('accept') || '').includes('text/event-stream')) {
    return;
  }

  // Handle different types of requests
  if (url.pathname.startsWith('/api/')) {
    // API requests - network first with cache fallback
    event.respondWith(handleApiRequest(request));
  } else if (url.pathname.startsWith('/_next/static/')) {
    // Static assets - cache first
    event.respondWith(handleStaticRequest(request));
  } else if (isAppPage(url.pathname)) {
    // App pages - network first with cache fallback
    event.respondWith(handlePageRequest(request));
  } else {
    // Other requests (e.g. OAuth authorize/callback navigations) - network
    // only, but don't let a transient fetch failure surface as an unhandled
    // rejection / opaque network-error response for the page.
    event.respondWith(
      fetch(request).catch((error) => {
        return new Response(
          `Network error: ${error && error.message ? error.message : 'Failed to fetch'}`,
          { status: 503, statusText: 'Service Unavailable' }
        );
      })
    );
  }
});

// Page two onward of a task download (ADEV-1610). Its cursor changes with the
// tasks, so each download would leave another copy of up to 1,000 tasks behind.
// Offline, tasks come from IndexedDB.
function isLaterTaskPage(request) {
  const url = new URL(request.url);
  return url.pathname === '/api/v1/tasks' && Boolean(url.searchParams.get('cursor'));
}

// Handle API requests
async function handleApiRequest(request) {
  try {
    // Try network first
    const networkResponse = await fetch(request);

    if (networkResponse.ok && !isLaterTaskPage(request)) {
      // Cache successful responses
      const cache = await caches.open(DYNAMIC_CACHE_NAME);
      cache.put(request, networkResponse.clone());
    }
    
    return networkResponse;
  } catch (error) {
    // Network failed, trying cache
    
    // Fallback to cache
    const cachedResponse = await caches.match(request);
    if (cachedResponse) {
      return cachedResponse;
    }
    
    // Return offline response for API requests
    return new Response(
      JSON.stringify({ 
        error: 'Offline', 
        message: 'You are offline. Please check your connection.' 
      }),
      {
        status: 503,
        statusText: 'Service Unavailable',
        headers: { 'Content-Type': 'application/json' }
      }
    );
  }
}

// Handle static asset requests
async function handleStaticRequest(request) {
  // Try cache first
  const cachedResponse = await caches.match(request);
  if (cachedResponse) {
    return cachedResponse;
  }
  
  try {
    // Fallback to network
    const networkResponse = await fetch(request);
    if (networkResponse.ok) {
      const cache = await caches.open(STATIC_CACHE_NAME);
      cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch (error) {
    // Failed to fetch static asset
    throw error;
  }
}

// Handle page requests
async function handlePageRequest(request) {
  try {
    // Try network first
    const networkResponse = await fetch(request);
    
    if (networkResponse.ok) {
      // Cache successful responses
      const cache = await caches.open(DYNAMIC_CACHE_NAME);
      cache.put(request, networkResponse.clone());
    }
    
    return networkResponse;
  } catch (error) {
    // Network failed, trying cache
    
    // Fallback to cache. A navigation ignores the query: /lists/X?task=Y is
    // the same page as /lists/X with a task open (AWTD-1417).
    const cachedResponse = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
    if (cachedResponse) {
      return cachedResponse;
    }
    
    // Fallback to index.html for SPA routing
    if (request.mode === 'navigate') {
      const indexResponse = await caches.match('/');
      if (indexResponse) {
        return indexResponse;
      }
    }
    
    throw error;
  }
}

// Handle background sync for offline actions
self.addEventListener('sync', (event) => {

  if (event.tag === 'background-sync' || event.tag === 'sync-mutations') {
    event.waitUntil(doBackgroundSync());
  } else if (event.tag === 'sync-data') {
    event.waitUntil(doDataSync());
  }
});

async function doBackgroundSync() {

  // Get pending actions from IndexedDB
  try {
    const pendingActions = await getPendingActions();

    if (pendingActions.length === 0) {
      return;
    }


    let successCount = 0;
    let failedCount = 0;

    for (const action of pendingActions) {
      try {
        const response = await syncAction(action);

        // Handle ID mapping for creates
        if (action.type === 'create' && action.tempId) {
          const responseData = await response.json();
          if (responseData.id && responseData.id !== action.tempId) {
            // Save ID mapping
            await db.idMappings.put({
              tempId: action.tempId,
              realId: responseData.id,
              entity: action.entity,
              timestamp: Date.now()
            });

            // Remove temp entity
            if (action.entity === 'task') {
              await db.tasks.delete(action.tempId);
            } else if (action.entity === 'list') {
              await db.lists.delete(action.tempId);
            } else if (action.entity === 'comment') {
              await db.comments.delete(action.tempId);
            }

          }
        }

        await removePendingAction(action.id);
        successCount++;
      } catch (error) {

        // Update retry count
        const retryCount = (action.retryCount || 0) + 1;
        if (retryCount >= 3) {
          // Mark as failed after 3 retries
          await db.mutations.update(action.id, {
            status: 'failed',
            retryCount,
            lastError: error.message
          });
        } else {
          await db.mutations.update(action.id, { retryCount });
        }
        failedCount++;
      }
    }


    // Notify clients of sync completion
    const clients = await self.clients.matchAll();
    clients.forEach(client => {
      client.postMessage({
        type: 'SYNC_COMPLETE',
        data: { success: successCount, failed: failedCount }
      });
    });

  } catch (error) {
  }
}

// Perform full data sync (fetch latest from server)
async function doDataSync() {

  try {
    // Fetch latest tasks
    const tasksResponse = await fetch('/api/tasks', { credentials: 'include' });
    if (tasksResponse.ok) {
      const tasksData = await tasksResponse.json();
      const tasks = tasksData.tasks || tasksData || [];

      // Bulk update IndexedDB
      await db.transaction('rw', db.tasks, async () => {
        for (const task of tasks) {
          await db.tasks.put(task);
        }
      });

    }

    // Fetch latest lists
    const listsResponse = await fetch('/api/lists', { credentials: 'include' });
    if (listsResponse.ok) {
      const listsData = await listsResponse.json();
      const lists = listsData.lists || listsData || [];
      const serverListIds = new Set(lists.map(l => l.id));

      await db.transaction('rw', db.lists, async () => {
        // Remove lists that no longer exist on server
        const localLists = await db.lists.toArray();
        for (const localList of localLists) {
          if (!serverListIds.has(localList.id)) {
            await db.lists.delete(localList.id);
          }
        }
        // Update/add lists from server
        for (const list of lists) {
          await db.lists.put(list);
        }
      });

    }

    // Update sync cursor
    await db.syncCursors.put({
      entity: 'task',
      cursor: new Date().toISOString(),
      lastSync: Date.now()
    });

    await db.syncCursors.put({
      entity: 'list',
      cursor: new Date().toISOString(),
      lastSync: Date.now()
    });

    // Notify clients
    const clients = await self.clients.matchAll();
    clients.forEach(client => {
      client.postMessage({
        type: 'DATA_SYNC_COMPLETE',
        data: { timestamp: Date.now() }
      });
    });

  } catch (error) {
  }
}

// Initialize IndexedDB connection for offline sync
const db = new Dexie('AstridOfflineDB');

// Version 1: Original schema
db.version(1).stores({
  tasks: 'id, listId, assignedToId, dueDate, completed, updatedAt',
  lists: 'id, ownerId, privacy, updatedAt, isFavorite',
  users: 'id, email',
  publicTasks: 'id, listId, updatedAt',
  mutations: 'id, type, entity, entityId, timestamp, status'
});

// Version 2: Add comments, idMappings
db.version(2).stores({
  tasks: 'id, listId, assignedToId, dueDate, completed, updatedAt',
  lists: 'id, ownerId, privacy, updatedAt, isFavorite',
  users: 'id, email',
  publicTasks: 'id, listId, updatedAt',
  comments: 'id, taskId, authorId, createdAt',
  mutations: 'id, type, entity, entityId, timestamp, status, parentId',
  idMappings: 'tempId, realId, entity, timestamp'
});

// Version 3: Add listMembers, attachments, syncCursors for full offline support
db.version(3).stores({
  tasks: 'id, listId, assignedToId, dueDate, completed, updatedAt',
  lists: 'id, ownerId, privacy, updatedAt, isFavorite',
  users: 'id, email',
  publicTasks: 'id, listId, updatedAt',
  comments: 'id, taskId, authorId, createdAt',
  mutations: 'id, type, entity, entityId, timestamp, status, parentId',
  idMappings: 'tempId, realId, entity, timestamp',
  listMembers: 'id, listId, userId, role, syncStatus',
  attachments: 'id, taskId, commentId, cachedAt, accessedAt, syncStatus',
  syncCursors: 'entity, lastSync'
});

// Helper functions for IndexedDB operations
async function getPendingActions() {
  try {
    // Get pending mutations from IndexedDB
    const mutations = await db.mutations
      .where('status')
      .equals('pending')
      .sortBy('timestamp');

    return mutations || [];
  } catch (error) {
    return [];
  }
}

async function syncAction(mutation) {
  // Sync the mutation with the server
  const response = await fetch(mutation.endpoint, {
    method: mutation.method,
    headers: {
      'Content-Type': 'application/json',
    },
    body: mutation.data ? JSON.stringify(mutation.data) : undefined,
    credentials: 'include'
  });

  if (!response.ok) {
    throw new Error(`Sync failed: ${response.status} ${response.statusText}`);
  }

  return response;
}

async function removePendingAction(actionId) {
  try {
    // Remove the synced mutation from IndexedDB
    await db.mutations.delete(actionId);
  } catch (error) {
  }
}

// The worker's own words in the user's language (AWTD-1592). It cannot read the
// locale files, and a push can wake it with no page open, so a server push brings
// them in data.labels and each reminder the page schedules carries them too.
// Anything missing keeps this English, which is what an older payload gets.
// `{title}` and `{minutes}` are filled in here.
const ENGLISH_LABELS = {
  openApp: 'Open App',
  dismiss: 'Dismiss',
  viewTask: 'View Task',
  snooze15: 'Snooze 15min',
  markComplete: 'Mark Complete',
  reminderTitle: 'Task Reminder',
  dueTitle: 'Task Due',
  dueNowBody: '{title} is due now',
  overdueTitle: 'Task Overdue',
  overdueBody: '{title} is overdue',
  snoozedTitle: 'Task Snoozed',
  snoozedBody: 'Reminder snoozed for {minutes} minutes',
  snoozeFailedTitle: 'Snooze Failed',
  snoozeFailedBody: 'Failed to snooze reminder. Please try again.',
  completedTitle: 'Task Completed',
  completedBody: 'Task marked as complete!',
  completeFailedTitle: 'Complete Failed',
  completeFailedBody: 'Failed to mark task as complete. Please try again.',
};

function label(labels, key, values) {
  const source = (labels && typeof labels[key] === 'string' && labels[key]) || ENGLISH_LABELS[key];
  // A function replacer, so a `$` in a task title is inserted as typed.
  return source.replace(/\{(title|minutes)\}/g, (match, name) =>
    values && values[name] !== undefined ? String(values[name]) : match);
}

// Handle push notifications
self.addEventListener('push', (event) => {
  if (event.data) {
    const data = event.data.json();
    const labels = data.data && data.data.labels;
    
    const options = {
      body: data.body,
      icon: data.icon || '/brand-icon/icon-192.png',
      badge: data.badge || '/brand-icon/icon-72.png',
      vibrate: [100, 50, 100],
      data: data.data,
      actions: data.actions || [
        {
          action: 'open',
          title: label(labels, 'openApp'),
        },
        {
          action: 'dismiss',
          title: label(labels, 'dismiss'),
        }
      ],
      requireInteraction: true, // Keep notification until user interacts
      // One for each task, and one for each chat (ADEV-1701)
      tag: data.data?.taskId ? `task-${data.data.taskId}` : data.data?.channelId ? `chat-${data.data.channelId}` : 'general'
    };
    
    event.waitUntil(
      self.registration.showNotification(data.title, options)
    );
  }
});

// An OS notification stands for its task's or chat's rows in the app's own list, so dealing with
// one clears those rows, on every device (ADEV-1695). A due reminder has no row there.
async function clearInAppNotifications(notificationData) {
  const { taskId, channelId, action } = notificationData;
  if ((!taskId && !channelId) || action === 'task_reminder') {
    return;
  }
  try {
    await fetch('/api/v1/notifications', {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(taskId ? { taskIds: [taskId] } : { channelIds: [channelId] })
    });
  } catch (error) {
    // Offline: the rows stay unread, and can still be cleared in the app.
  }
}

// Swiped away or dismissed by the person. Closing one from code does not fire this.
self.addEventListener('notificationclose', (event) => {
  event.waitUntil(clearInAppNotifications(event.notification.data || {}));
});

// Handle notification clicks
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const notificationData = event.notification.data || {};
  const action = event.action;

  if (action === 'snooze_15') {
    // Handle snooze action
    event.waitUntil(handleSnoozeAction(notificationData, 15));
  } else if (action === 'snooze_60') {
    // Handle 1 hour snooze
    event.waitUntil(handleSnoozeAction(notificationData, 60));
  } else if (action === 'complete') {
    // Handle complete action
    event.waitUntil(handleCompleteAction(notificationData));
  } else if (action === 'dismiss') {
    // Closed above, and dealt with
    event.waitUntil(clearInAppNotifications(notificationData));
  } else {
    event.waitUntil(clearInAppNotifications(notificationData));
    // Default action - open the app with deep linking
    const targetUrl = notificationData.url || '/';
    event.waitUntil(openAppWindow(targetUrl));
  }
});

// Helper function to open app window with proper deep linking
async function openAppWindow(url) {
  try {
    // Check if app is already open
    const clients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    });
    
    // If app is already open, focus and navigate to the URL
    for (const client of clients) {
      if (client.url.includes(self.location.origin)) {
        await client.focus();
        if (url !== '/') {
          // Navigate to specific task/page
          client.postMessage({
            type: 'NAVIGATE',
            url: url
          });
        }
        return;
      }
    }
    
    // App is not open, open new window
    await self.clients.openWindow(url);
  } catch (error) {
  }
}

// Handle snooze action
async function handleSnoozeAction(notificationData, minutes) {
  try {
    if (!notificationData.taskId) {
      return;
    }
    
    // A new reminderTime re-arms the server's reminder, which is how the native
    // apps snooze (AWTD-1038). This used to POST /api/reminders/:taskId/snooze,
    // a route AWTD-839 deleted, so every snooze 404'd (AWTD-1405).
    const response = await fetch(`/api/v1/tasks/${notificationData.taskId}`, {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reminderTime: new Date(Date.now() + minutes * 60 * 1000).toISOString() })
    });
    
    if (response.ok) {
      // Show success notification
      await self.registration.showNotification(label(notificationData.labels, 'snoozedTitle'), {
        body: label(notificationData.labels, 'snoozedBody', { minutes }),
        icon: '/brand-icon/icon-192.png',
        tag: 'snooze-success',
        silent: true,
        actions: []
      });
    } else {
      throw new Error(`Snooze failed: ${response.status}`);
    }
  } catch (error) {
    // Show error notification
    await self.registration.showNotification(label(notificationData.labels, 'snoozeFailedTitle'), {
      body: label(notificationData.labels, 'snoozeFailedBody'),
      icon: '/brand-icon/icon-192.png',
      tag: 'snooze-error'
    });
  }
}

// Handle complete action
//
// Completing a task that is not yours asks first (ADEV-56, ADEV-71), and a
// service worker has no page to ask on. So Complete completes from here only
// when the sender marked the task as the recipient's own — the cron's push and
// the page's client-side reminders both answer `completesWithoutAsking` with the
// app's one rule (lib/task-leading-control.ts) — and OPENS anything else, where
// completing it asks like everywhere else. A payload that does not say (an
// older notification, a reminder whose assignee was unknown) opens too: a
// silent completion of someone else's task is the outcome that cannot be undone.
async function handleCompleteAction(notificationData) {
  try {
    if (!notificationData.taskId) {
      return;
    }
    if (notificationData.completesWithoutAsking !== true) {
      await openAppWindow(notificationData.url || `/tasks/${notificationData.taskId}`);
      return;
    }
    
    // PATCH /api/tasks/:id went with AWTD-839, so Complete 404'd too (AWTD-1405).
    const response = await fetch(`/api/v1/tasks/${notificationData.taskId}`, {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ completed: true })
    });
    
    if (response.ok) {
      // Show success notification
      await self.registration.showNotification(label(notificationData.labels, 'completedTitle'), {
        body: label(notificationData.labels, 'completedBody'),
        icon: '/brand-icon/icon-192.png',
        tag: 'complete-success',
        silent: true,
        actions: []
      });
    } else {
      throw new Error(`Complete failed: ${response.status}`);
    }
  } catch (error) {
    // Show error notification
    await self.registration.showNotification(label(notificationData.labels, 'completeFailedTitle'), {
      body: label(notificationData.labels, 'completeFailedBody'),
      icon: '/brand-icon/icon-192.png',
      tag: 'complete-error'
    });
  }
}

// Client-side reminder scheduling
// Keyed by `${taskId}:${type}`: a task has a due AND an overdue reminder, and
// keying by taskId alone let the second cancel the first (AWTD-1346).
let scheduledReminders = new Map(); // Store scheduled reminder timeouts

function reminderKey(taskId, type) {
  return `${taskId}:${type}`;
}

// Handle messages from the main app
self.addEventListener('message', (event) => {
  const { type, data } = event.data || {};
  
  if (type === 'NAVIGATE_RESPONSE') {
    // Main app has handled the navigation
  } else if (type === 'SCHEDULE_REMINDER') {
    // Schedule a client-side reminder
    scheduleClientReminder(data);
  } else if (type === 'CANCEL_REMINDER') {
    // Cancel a client-side reminder
    cancelClientReminder(data.taskId);
  } else if (type === 'SYNC_REMINDERS') {
    // Sync reminders with server
    syncRemindersWithServer(data.reminders);
  }
});

// Schedule a client-side reminder
function scheduleClientReminder(reminderData) {
  try {
    const { taskId, title, scheduledFor, type, userId, labels, completesWithoutAsking } = reminderData;
    const scheduledTime = new Date(scheduledFor);
    const now = new Date();
    
    if (scheduledTime <= now) {
      return;
    }
    
    const delay = scheduledTime.getTime() - now.getTime();
    const key = reminderKey(taskId, type);

    // Cancel any existing reminder of this kind for this task
    clearScheduledReminder(key);

    // Schedule the new reminder
    const timeoutId = setTimeout(async () => {
      await showClientReminder({
        taskId,
        title,
        type,
        userId,
        labels,
        completesWithoutAsking,
        scheduledFor: scheduledTime
      });
      
      // Remove from scheduled reminders
      scheduledReminders.delete(key);
    }, delay);

    // Store the timeout ID
    scheduledReminders.set(key, {
      timeoutId,
      reminderData,
      scheduledFor: scheduledTime
    });
    
  } catch (error) {
  }
}

function clearScheduledReminder(key) {
  const scheduled = scheduledReminders.get(key);
  if (scheduled) {
    clearTimeout(scheduled.timeoutId);
    scheduledReminders.delete(key);
  }
}

// Cancel every client-side reminder for a task
function cancelClientReminder(taskId) {
  for (const [key, scheduled] of scheduledReminders) {
    if (scheduled.reminderData.taskId === taskId) {
      clearScheduledReminder(key);
    }
  }
}

// Show a client-side reminder notification
async function showClientReminder(reminderData) {
  try {
    // Check notification permission first
    if (Notification.permission !== 'granted') {
      return;
    }

    const { taskId, title, type, labels, completesWithoutAsking } = reminderData;

    let notificationTitle = label(labels, 'reminderTitle');
    let notificationBody = title;

    if (type === 'overdue_reminder') {
      notificationTitle = label(labels, 'overdueTitle');
      notificationBody = label(labels, 'overdueBody', { title });
    } else if (type === 'due_reminder') {
      notificationTitle = label(labels, 'dueTitle');
      notificationBody = label(labels, 'dueNowBody', { title });
    }

    const options = {
      body: notificationBody,
      icon: '/brand-icon/icon-192.png',
      badge: '/brand-icon/icon-72.png',
      vibrate: [100, 50, 100],
      data: {
        taskId,
        action: 'task_reminder',
        url: `/tasks/${taskId}`,
        source: 'client-side',
        completesWithoutAsking: completesWithoutAsking === true
      },
      actions: [
        { action: 'open', title: label(labels, 'viewTask') },
        { action: 'snooze_15', title: label(labels, 'snooze15') },
        { action: 'complete', title: label(labels, 'markComplete') }
      ],
      requireInteraction: true,
      tag: `task-${taskId}`
    };

    await self.registration.showNotification(notificationTitle, options);
  } catch (error) {
    // Silently fail - notification errors are not critical
  }
}

// Sync reminders with server data
function syncRemindersWithServer(serverReminders) {
  try {
    // Cancel all existing client-side reminders
    for (const [key] of scheduledReminders) {
      clearScheduledReminder(key);
    }
    
    // Schedule new reminders based on server data
    for (const reminder of serverReminders) {
      if (reminder.status === 'pending') {
        scheduleClientReminder(reminder);
      }
    }
    
  } catch (error) {
  }
}

// Clean up expired reminders periodically
setInterval(() => {
  const now = new Date();
  for (const [key, scheduled] of scheduledReminders) {
    if (scheduled.scheduledFor < now) {
      clearScheduledReminder(key);
    }
  }
}, 5 * 60 * 1000); // Check every 5 minutes
