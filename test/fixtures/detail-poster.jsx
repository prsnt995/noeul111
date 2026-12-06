// Development-only fixture; upload requests should be intercepted by the browser test.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DetailPosterEditor } from '../../src/components/admin/DetailPosterEditor.jsx';
import { DetailContentBand } from '../../src/components/product/DetailContentBand.jsx';
import { LanguageProvider } from '../../src/context/LanguageContext.jsx';
import '../../src/index.css';
import '../../src/styles/storefront.css';
import '../../src/styles/admin.css';
function Fixture() {
  const [block, setBlock] = useState({ type: 'detail_poster', sections: [], alt: '리본 양말 상세 안내' });
  const [pending, setPending] = useState(false);
  return <main>
    <details open><summary>Admin preview</summary><DetailPosterEditor block={block} onChange={patch => setBlock(b => ({ ...b, ...patch }))} onPendingChange={setPending} /><button disabled={pending} type="button">Save product</button></details>
    <section id="storefront" style={{ maxWidth: 1200, margin: '0 auto' }}><LanguageProvider><DetailContentBand blocks={[block]} /></LanguageProvider></section>
  </main>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
