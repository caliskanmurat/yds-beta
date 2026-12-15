// Yalnız kişisel yazımlar ortak kilidi paylaşır. Okuma/gezinme ağ denetimini beklemez.
export class ActionGate {
  #tasks = new Set();
  #writing = false;
  constructor({ changed = () => {}, failed = () => {} } = {}) { this.changed = changed; this.failed = failed; }
  get writing() { return this.#writing; }
  pending(key) { return this.#tasks.has(key); }
  async run(key, operation, { write = false } = {}) {
    if (this.#tasks.has(key) || write && this.#writing) return;
    this.#tasks.add(key); if (write) this.#writing = true;
    try { this.changed(); return await operation(); }
    catch (error) { this.failed(error); }
    finally {
      this.#tasks.delete(key); if (write) this.#writing = false;
      // Görünüm hatası kilidi kalıcı bırakamaz.
      try { this.changed(); } catch (error) { this.failed(error); }
    }
  }
}

export const yieldToBrowser = () => new Promise(resolve => setTimeout(resolve, 0));
