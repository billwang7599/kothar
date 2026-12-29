import { useRef, useState, type DragEvent } from 'react'

const carriesFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')

/** Files dragged over an element: over is true while they're held there. handlers go on the element that takes the drop. */
export function useFilesOver(drop: (files: DataTransfer) => void) {
  // How many elements inside it the drag has entered and not left.
  const depth = useRef(0)
  const [over, setOver] = useState(false)
  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      depth.current++
      setOver(true)
    },
    onDragLeave: (e: DragEvent) => {
      if (!carriesFiles(e) || --depth.current > 0) return
      setOver(false)
    },
    onDragOver: (e: DragEvent) => carriesFiles(e) && e.preventDefault(),
    onDrop: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      depth.current = 0
      setOver(false)
      drop(e.dataTransfer)
    },
  }
  return { over, handlers }
}
