import { Route, Routes } from 'react-router'
import NotFoundPage from '../NotFoundPage.tsx'
import { Contents } from './Contents.tsx'
import { Editor } from './Editor.tsx'
import { PageView } from './PageView.tsx'

/** The handbook: its contents at /handbook, each page at /handbook/:id, and the editor below it. */
export default function HandbookPage() {
  return (
    <Routes>
      <Route index element={<Contents />} />
      <Route path="new" element={<Editor />} />
      <Route path=":id" element={<PageView />} />
      <Route path=":id/edit" element={<Editor />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
