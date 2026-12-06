// Stand-in for the `homey` module, which only exists inside the Homey runtime.
// Aliased in vitest.config.mjs. Only the parts the app, driver and device use are implemented.

class App {
  homey: unknown

  constructor(homey: unknown) {
    this.homey = homey
  }

  log(...args: unknown[]) {}

  error(...args: unknown[]) {}
}

class Device {
  homey: unknown
  capabilities: string[]
  capabilityValues = new Map<string, unknown>()
  /** Every setCapabilityValue call, in order. */
  capabilityWrites: [string, unknown][] = []
  settings: Record<string, unknown>
  data: Record<string, unknown>
  available = true
  unavailableMessage: string | undefined
  errors: unknown[][] = []

  constructor(homey: unknown, options: {
    settings?: Record<string, unknown>,
    data?: Record<string, unknown>,
    capabilities?: string[],
    /** Values as Homey keeps them across app restarts. */
    values?: Record<string, unknown>,
  } = {}) {
    this.homey = homey
    this.settings = { ...options.settings }
    this.data = { id: 'DEVICE-1', ...options.data }
    this.capabilities = [...(options.capabilities ?? [])]
    for (const [id, value] of Object.entries(options.values ?? {})) this.capabilityValues.set(id, value)
  }

  // Like Homey: a capability that was never set reads as null.
  getCapabilityValue(id: string) {
    return this.capabilityValues.has(id) ? this.capabilityValues.get(id) : null
  }

  async setCapabilityValue(id: string, value: unknown) {
    if (!this.capabilities.includes(id)) {
      throw new Error(`Device has no capability ${id}`)
    }
    this.capabilityValues.set(id, value)
    this.capabilityWrites.push([id, value])
  }

  capabilityListeners = new Map<string, (value: unknown) => Promise<unknown>>()

  registerCapabilityListener(id: string, listener: (value: unknown) => Promise<unknown>) {
    this.capabilityListeners.set(id, listener)
  }

  hasCapability(id: string) {
    return this.capabilities.includes(id)
  }

  async addCapability(id: string) {
    if (!this.capabilities.includes(id)) {
      this.capabilities.push(id)
    }
  }

  async setAvailable() {
    this.available = true
    this.unavailableMessage = undefined
  }

  async setUnavailable(message?: string) {
    this.available = false
    this.unavailableMessage = message
  }

  warning: string | null = null

  async setWarning(message: string) {
    this.warning = message
  }

  async unsetWarning() {
    this.warning = null
  }

  async setSettings(settings: Record<string, unknown>) {
    Object.assign(this.settings, settings)
  }

  getAvailable() {
    return this.available
  }

  getSetting(key: string) {
    return this.settings[key]
  }

  getSettings() {
    return this.settings
  }

  getData() {
    return this.data
  }

  log(...args: unknown[]) {}

  error(...args: unknown[]) {
    this.errors.push(args)
  }
}

class Driver {
  homey: unknown

  constructor(homey: unknown) {
    this.homey = homey
  }

  log(...args: unknown[]) {}

  error(...args: unknown[]) {}
}

export default { App, Device, Driver }
