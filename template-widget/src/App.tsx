// Starter screen. The builder replaces this with the product, keeping the classes from index.css.
export default function App() {
  return (
    <main>
      <header>
        <h1 className="w-title">Widget</h1>
        <p className="w-sub">Nothing has been built yet.</p>
      </header>
      <section className="w-card">
        <div className="w-field">
          <label className="w-label" htmlFor="example">
            Example field
          </label>
          <input className="w-input" id="example" />
        </div>
        <div className="w-row">
          <span>Example rule</span>
          <span className="w-badge ok">Pass</span>
        </div>
      </section>
    </main>
  );
}
