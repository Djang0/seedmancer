import { useEffect, useRef } from 'react'
import './inklab.css'
import { mountInkLab } from './inklab.ts'

export default function InkView() {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => mountInkLab(host.current!), [])
  return <div className="ink-host" ref={host} />
}
