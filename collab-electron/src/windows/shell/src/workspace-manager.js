/**
 * Workspace lifecycle: add, switch, remove.
 * WorkRoom (git worktree) tab management.
 * Dropdown rendering and empty state management.
 */

import { splitFilepath } from "./tile-renderer.js";

export function createWorkspaceManager({
	panelNav, workspaceMenuItems, workspaceTriggerParent,
	workspaceTriggerName, configs, createWebview,
	handleDndMessage, onNoteSurfaceFocus, onSwitch,
	onApplyNavVisibility, onWorkroomSwitch,
}) {
	const workspaces = [];
	let activeIndex = -1;
	let emptyStateEl = null;
	let dropdownOpen = false;

	/** Per-workspace metadata from the config (Workspace objects). */
	let workspaceConfigs = [];

	const workroomTabsEl = document.getElementById("workroom-tabs");

	function showEmptyState() {
		if (emptyStateEl) return;
		emptyStateEl = document.createElement("div");
		emptyStateEl.id = "empty-state";
		emptyStateEl.textContent = "No workspace open";
		panelNav.appendChild(emptyStateEl);
	}

	function hideEmptyState() {
		if (emptyStateEl) {
			emptyStateEl.remove();
			emptyStateEl = null;
		}
	}

	function openDropdown() {
		dropdownOpen = true;
		const menu =
			document.getElementById("workspace-menu");
		menu.classList.remove("hidden");
		panelNav.classList.add("dropdown-open");
	}

	function closeDropdown() {
		dropdownOpen = false;
		const menu =
			document.getElementById("workspace-menu");
		menu.classList.add("hidden");
		panelNav.classList.remove("dropdown-open");
	}

	function renderDropdown() {
		workspaceMenuItems.innerHTML = "";

		for (let i = 0; i < workspaces.length; i++) {
			const ws = workspaces[i];
			const wsConfig = workspaceConfigs[i];
			const displayName = wsConfig?.name || ws.path.split("/").pop() || ws.path;

			const item = document.createElement("button");
			item.type = "button";
			item.className =
				"dropdown-item" +
				(i === activeIndex ? " active" : "");
			item.title = ws.path;

			const labelSpan = document.createElement("span");
			labelSpan.className = "dropdown-item-label";

			const nameSpan = document.createElement("span");
			nameSpan.className = "dropdown-item-name";
			nameSpan.textContent = displayName;
			labelSpan.appendChild(nameSpan);

			item.appendChild(labelSpan);

			const removeBtn = document.createElement("button");
			removeBtn.type = "button";
			removeBtn.className = "ws-remove";
			removeBtn.innerHTML = "&times;";
			removeBtn.title = "Remove workspace";
			removeBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				closeDropdown();
				removeWorkspace(i);
			});
			item.appendChild(removeBtn);

			item.addEventListener("click", () => {
				closeDropdown();
				switchWorkspace(i);
			});

			workspaceMenuItems.appendChild(item);
		}

		if (activeIndex >= 0 && workspaces[activeIndex]) {
			const wsConfig = workspaceConfigs[activeIndex];
			if (wsConfig?.name) {
				workspaceTriggerParent.textContent = "";
				workspaceTriggerName.textContent = wsConfig.name;
			} else {
				const { parent, name } =
					splitFilepath(workspaces[activeIndex].path);
				workspaceTriggerParent.textContent = parent;
				workspaceTriggerName.textContent = name;
			}
		} else {
			workspaceTriggerParent.textContent = "";
			workspaceTriggerName.textContent = "No workspace";
		}
	}

	// ── WorkRoom tabs ──

	function renderWorkroomTabs() {
		if (!workroomTabsEl) return;
		workroomTabsEl.innerHTML = "";

		if (activeIndex < 0) return;
		const wsConfig = workspaceConfigs[activeIndex];
		if (!wsConfig || !wsConfig.workrooms) return;

		const activeWr = wsConfig.activeWorkroom ?? 0;

		for (let i = 0; i < wsConfig.workrooms.length; i++) {
			const wr = wsConfig.workrooms[i];
			const tab = document.createElement("button");
			tab.type = "button";
			tab.className = "workroom-tab" + (i === activeWr ? " active" : "");
			tab.textContent = wr.branch;

			tab.addEventListener("click", () => {
				if (i === activeWr) return;
				switchWorkroom(i);
			});

			// Close button (not for root workroom)
			if (!wr.isRoot) {
				const closeBtn = document.createElement("span");
				closeBtn.className = "workroom-tab-close";
				closeBtn.innerHTML = "&times;";
				closeBtn.addEventListener("click", (e) => {
					e.stopPropagation();
					removeWorkroom(wr.id);
				});
				tab.appendChild(closeBtn);
			}

			workroomTabsEl.appendChild(tab);
		}

		// Add "+" button
		const addBtn = document.createElement("button");
		addBtn.type = "button";
		addBtn.className = "workroom-add-btn";
		addBtn.textContent = "+";
		addBtn.title = "New WorkRoom (branch)";
		addBtn.addEventListener("click", () => {
			promptAddWorkroom();
		});
		workroomTabsEl.appendChild(addBtn);
	}

	function promptAddWorkroom() {
		if (!workroomTabsEl) return;
		// Remove existing input if any
		const existing = workroomTabsEl.querySelector(".workroom-inline-input");
		if (existing) { existing.remove(); return; }

		const input = document.createElement("input");
		input.type = "text";
		input.className = "workroom-inline-input";
		input.placeholder = "branch name";
		input.spellcheck = false;

		// Insert before the "+" button
		const addBtn = workroomTabsEl.querySelector(".workroom-add-btn");
		if (addBtn) {
			workroomTabsEl.insertBefore(input, addBtn);
		} else {
			workroomTabsEl.appendChild(input);
		}
		input.focus();

		async function submit() {
			const branchName = input.value.trim();
			input.remove();
			if (!branchName) return;

			const wsConfig = workspaceConfigs[activeIndex];
			if (!wsConfig) return;

			const result = await window.shellApi.workroomAdd({
				workspaceId: wsConfig.id,
				branchName,
			});

			if (result?.error) {
				// Show error in status area briefly
				const statusEl = document.createElement("span");
				statusEl.className = "workroom-error";
				statusEl.textContent = result.error;
				workroomTabsEl.appendChild(statusEl);
				setTimeout(() => statusEl.remove(), 3000);
				return;
			}

			if (result?.workspaces) {
				workspaceConfigs = result.workspaces;
				renderWorkroomTabs();
				const newWsConfig = workspaceConfigs[activeIndex];
				if (newWsConfig) {
					const wr = newWsConfig.workrooms[newWsConfig.activeWorkroom];
					if (wr) {
						updateActivePath(wr.path);
					}
				}
			}
		}

		input.addEventListener("keydown", (e) => {
			if (e.key === "Enter") { e.preventDefault(); submit(); }
			if (e.key === "Escape") { input.remove(); }
		});
		input.addEventListener("blur", () => {
			// Small delay to allow click-away vs submit race
			setTimeout(() => { if (input.parentNode) input.remove(); }, 150);
		});
	}

	async function switchWorkroom(wrIndex) {
		const wsConfig = workspaceConfigs[activeIndex];
		if (!wsConfig) return;

		// Save current canvas before switching
		if (onWorkroomSwitch) {
			await onWorkroomSwitch("before-switch");
		}

		await window.shellApi.workroomSwitch({
			workspaceId: wsConfig.id,
			workroomIndex: wrIndex,
		});

		wsConfig.activeWorkroom = wrIndex;
		const wr = wsConfig.workrooms[wrIndex];
		if (wr) {
			updateActivePath(wr.path);
		}
		renderWorkroomTabs();

		// Load new workroom's canvas
		if (onWorkroomSwitch) {
			await onWorkroomSwitch("after-switch");
		}
	}

	async function removeWorkroom(wrId) {
		const wsConfig = workspaceConfigs[activeIndex];
		if (!wsConfig) return;

		const result = await window.shellApi.workroomRemove({
			workspaceId: wsConfig.id,
			workroomId: wrId,
		});

		if (result?.error) {
			alert(result.error);
			return;
		}

		if (result?.workspaces) {
			workspaceConfigs = result.workspaces;
			const newWsConfig = workspaceConfigs[activeIndex];
			if (newWsConfig) {
				const wr = newWsConfig.workrooms[newWsConfig.activeWorkroom];
				if (wr) {
					updateActivePath(wr.path);
				}
			}
			renderWorkroomTabs();
		}
	}

	function updateActivePath(newPath) {
		if (activeIndex < 0 || !workspaces[activeIndex]) return;
		workspaces[activeIndex].path = newPath;
		workspaces[activeIndex].nav.send("workspace-changed", newPath);
	}

	// ── Workspace lifecycle ──

	function addWorkspace(path, wsConfig) {
		const navContainer = document.createElement("div");
		navContainer.className = "nav-container";
		navContainer.style.display = "none";
		panelNav.appendChild(navContainer);

		const navHandle = createWebview(
			"nav", configs.nav, navContainer, handleDndMessage,
		);
		navHandle.webview.addEventListener("focus", () => {
			onNoteSurfaceFocus("nav");
		});

		const wsData = { path, nav: navHandle, navContainer };
		workspaces.push(wsData);
		workspaceConfigs.push(wsConfig || null);

		navHandle.send("workspace-changed", path);

		hideEmptyState();
		renderDropdown();
		return wsData;
	}

	function switchWorkspace(index) {
		if (
			index === activeIndex ||
			index < 0 ||
			index >= workspaces.length
		) {
			return;
		}

		if (activeIndex >= 0 && workspaces[activeIndex]) {
			workspaces[activeIndex]
				.navContainer.style.display = "none";
		}

		activeIndex = index;
		workspaces[activeIndex]
			.navContainer.style.display = "";

		const wsPath = workspaces[activeIndex].path;
		workspaces[activeIndex].nav.send(
			"workspace-changed", wsPath,
		);

		onApplyNavVisibility();
		renderDropdown();
		renderWorkroomTabs();
		onSwitch(index);
	}

	async function removeWorkspace(index) {
		if (index < 0 || index >= workspaces.length) return;

		let result;
		try {
			result =
				await window.shellApi.workspaceRemove(index);
		} catch (err) {
			console.error(
				"[shell] Failed to remove workspace:", err,
			);
			return;
		}

		const ws = workspaces[index];
		ws.nav.webview.remove();
		ws.navContainer.remove();
		workspaces.splice(index, 1);
		workspaceConfigs.splice(index, 1);

		activeIndex = -1;

		if (workspaces.length === 0) {
			showEmptyState();
		} else if (
			result.active >= 0 &&
			result.active < workspaces.length
		) {
			switchWorkspace(result.active);
		}

		renderDropdown();
		renderWorkroomTabs();
	}

	function getAllNavWebviews() {
		return workspaces.map((ws) => ws.nav);
	}

	/**
	 * Returns the active workroom's path (for terminal CWD etc.)
	 */
	function getActiveCwd() {
		if (activeIndex < 0) return undefined;
		const wsConfig = workspaceConfigs[activeIndex];
		if (wsConfig?.workrooms) {
			const wr = wsConfig.workrooms[wsConfig.activeWorkroom ?? 0];
			if (wr) return wr.path;
		}
		return workspaces[activeIndex]?.path;
	}

	function setWorkspaceConfigs(configs) {
		workspaceConfigs = configs;
	}

	return {
		addWorkspace,
		switchWorkspace,
		removeWorkspace,
		getActiveWorkspace() {
			return workspaces[activeIndex] || null;
		},
		getActiveIndex() { return activeIndex; },
		getWorkspaces() { return workspaces; },
		getActiveCwd,
		setWorkspaceConfigs,
		renderDropdown,
		renderWorkroomTabs,
		getAllNavWebviews,
		showEmptyState,
		hideEmptyState,
		openDropdown,
		closeDropdown,
		isDropdownOpen() { return dropdownOpen; },
	};
}
