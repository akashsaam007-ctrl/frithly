export const metadata = { title: 'Workspace paused · Frithly' };

export default function Suspended() {
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div className="card pad" style={{ maxWidth: 440 }}>
        <h1 style={{ fontSize: 22 }}>This workspace is paused</h1>
        <p className="mut">Nothing is being sent or looked up while it’s paused, and your data is kept. Reply to any email from us, or write to hello@frithly.com, and we’ll sort it out.</p>
      </div>
    </main>
  );
}
