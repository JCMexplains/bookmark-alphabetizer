// Background service worker for Bookmark Alphabetizer

let sortingFolders = new Set(); // Track folders currently being sorted
let pendingSorts = new Map(); // Map of parentId to timeout ID

/**
 * Sorts bookmarks alphabetically within a folder
 * @param {string} parentId - The ID of the folder to sort
 */
async function sortBookmarks(parentId) {
  // Prevent concurrent sorting of the same folder
  if (sortingFolders.has(parentId)) {
    console.log(`Skipping sort for ${parentId} - already in progress`);
    return;
  }

  sortingFolders.add(parentId);

  try {
    const children = await chrome.bookmarks.getChildren(parentId);

    if (!children || children.length <= 1) {
      return;
    }

    // Separate folders and bookmarks
    const folders = children.filter(child => child.url === undefined);
    const bookmarks = children.filter(child => child.url !== undefined);

    // Sort both arrays alphabetically by title (case-insensitive)
    folders.sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
    bookmarks.sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()));

    // Combine: folders first, then bookmarks
    const sortedChildren = [...folders, ...bookmarks];

    // Check if reordering is needed
    let needsReordering = false;
    for (let i = 0; i < sortedChildren.length; i++) {
      if (sortedChildren[i].id !== children[i].id) {
        needsReordering = true;
        break;
      }
    }

    // Reorder bookmarks sequentially if needed (prevents race conditions)
    if (needsReordering) {
      for (let i = 0; i < sortedChildren.length; i++) {
        const child = sortedChildren[i];
        // Only move if the position actually changed
        if (children[i]?.id !== child.id) {
          try {
            await chrome.bookmarks.move(child.id, {
              parentId: parentId,
              index: i
            });
          } catch (error) {
            console.error(`Failed to move bookmark ${child.id}:`, error);
            // Continue with other bookmarks even if one fails
          }
        }
      }
    }

    // Recursively sort folders sequentially
    for (const folder of folders) {
      await sortBookmarks(folder.id);
    }

  } catch (error) {
    console.error(`Error sorting bookmarks in folder ${parentId}:`, error);
  } finally {
    // Always clean up tracking state
    sortingFolders.delete(parentId);
  }
}

/**
 * Sorts all bookmarks in the entire bookmark tree
 */
async function sortAllBookmarks() {
  try {
    const bookmarkTreeNodes = await chrome.bookmarks.getTree();

    if (bookmarkTreeNodes && bookmarkTreeNodes.length > 0) {
      const rootNode = bookmarkTreeNodes[0];
      if (rootNode.children) {
        for (const child of rootNode.children) {
          await sortBookmarks(child.id);
        }
      }
    }
    console.log('All bookmarks sorted successfully');
  } catch (error) {
    console.error('Error sorting all bookmarks:', error);
  }
}

/**
 * Debounce function to prevent too many sorts
 * @param {string} parentId - The folder ID to sort
 * @param {number} delay - Delay in milliseconds before sorting
 */
function debouncedSort(parentId, delay = 800) {
  // Clear any existing timeout for this folder
  if (pendingSorts.has(parentId)) {
    clearTimeout(pendingSorts.get(parentId));
  }

  // Schedule new sort
  const timeoutId = setTimeout(async () => {
    pendingSorts.delete(parentId);
    await sortBookmarks(parentId);
  }, delay);

  pendingSorts.set(parentId, timeoutId);
}

// Listen for bookmark creation
chrome.bookmarks.onCreated.addListener(function(id, bookmark) {
  if (bookmark.parentId && !sortingFolders.has(bookmark.parentId)) {
    debouncedSort(bookmark.parentId);
  }
});

// Listen for bookmark moves
chrome.bookmarks.onMoved.addListener(function(id, moveInfo) {
  // Don't re-sort if we're currently sorting these folders
  if (!sortingFolders.has(moveInfo.oldParentId) && moveInfo.oldParentId) {
    debouncedSort(moveInfo.oldParentId);
  }
  if (!sortingFolders.has(moveInfo.parentId) &&
      moveInfo.parentId &&
      moveInfo.parentId !== moveInfo.oldParentId) {
    debouncedSort(moveInfo.parentId);
  }
});

// Listen for bookmark title/URL changes
chrome.bookmarks.onChanged.addListener(async function(id, changeInfo) {
  try {
    const bookmarks = await chrome.bookmarks.get(id);
    if (bookmarks && bookmarks[0] && bookmarks[0].parentId) {
      const parentId = bookmarks[0].parentId;
      if (!sortingFolders.has(parentId)) {
        debouncedSort(parentId);
      }
    }
  } catch (error) {
    console.error('Error handling bookmark change:', error);
  }
});

// Listen for bookmark removal
chrome.bookmarks.onRemoved.addListener(function(id, removeInfo) {
  if (removeInfo.parentId && !sortingFolders.has(removeInfo.parentId)) {
    debouncedSort(removeInfo.parentId);
  }
});

// Sort all bookmarks when extension is installed or updated
chrome.runtime.onInstalled.addListener(async function() {
  console.log('Bookmark Alphabetizer installed. Sorting all bookmarks...');
  await sortAllBookmarks();
});

// Sort all bookmarks when the service worker starts
sortAllBookmarks();
