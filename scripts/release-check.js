const testerReleaseUrl = 'https://raw.githubusercontent.com/hershmanni/bsd-copy-paste/main/latest.json'
const installedVersion = chrome.runtime.getManifest().version
const updateStatus = document.getElementById('bsd-update-status')
const testerDownloads = document.getElementById('bsd-tester-downloads')
let releaseCheckInProgress = false

document.getElementById('bsd-installed-version').textContent = installedVersion

function parseReleaseVersion(version) {
    if (typeof version !== 'string' || !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/.test(version)) {
        return null
    }
    const parts = version.split('.').map(Number)
    return parts.some(part => part > 0) && parts.every(part => part <= 65535) ? parts : null
}

function compareReleaseVersions(first, second) {
    for (let index = 0; index < 4; index += 1) {
        const difference = (first[index] ?? 0) - (second[index] ?? 0)
        if (difference !== 0) {
            return Math.sign(difference)
        }
    }
    return 0
}

async function checkForTesterUpdate() {
    if (releaseCheckInProgress) {
        return
    }
    releaseCheckInProgress = true
    updateStatus.classList.remove('bsd-update-error')
    updateStatus.textContent = 'Checking for updates…'

    try {
        const response = await fetch(testerReleaseUrl, {
            cache: 'no-store',
            credentials: 'omit',
            redirect: 'error',
            referrerPolicy: 'no-referrer',
            signal: AbortSignal.timeout(10000)
        })
        if (!response.ok) {
            throw new Error('Tester release metadata is unavailable.')
        }

        const { version, modifiedTime } = await response.json()
        const latest = parseReleaseVersion(version)
        const modifiedAt = typeof modifiedTime === 'string' ? Date.parse(modifiedTime) : NaN
        if (!latest || !Number.isFinite(modifiedAt)) {
            throw new Error('Tester release metadata is invalid.')
        }

        const comparison = compareReleaseVersions(latest, installedVersion.split('.').map(Number))
        testerDownloads.hidden = comparison <= 0
        let message = 'Up to date.'
        if (comparison > 0) {
            message = 'Update available.'
        } else if (comparison < 0) {
            message = 'Your installed version is newer.'
        }
        const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(modifiedAt)
        updateStatus.textContent = `${message} Latest tester version ${version}. ZIP last modified ${date}.`
    } catch {
        testerDownloads.hidden = true
        updateStatus.classList.add('bsd-update-error')
        updateStatus.textContent = 'Couldn’t check for updates.'
    } finally {
        releaseCheckInProgress = false
    }
}

// A new document can miss its open event. Give Chrome a chance to deliver it first.
const initialReleaseCheck = setTimeout(checkForTesterUpdate, 250)

chrome.sidePanel.onOpened.addListener(async ({ windowId, tabId }) => {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
        if (document.visibilityState === 'visible' && tab?.windowId === windowId && (tabId == null || tab.id === tabId)) {
            clearTimeout(initialReleaseCheck)
            await checkForTesterUpdate()
        }
    } catch {
        // The panel's window can close during the tab lookup.
    }
})
