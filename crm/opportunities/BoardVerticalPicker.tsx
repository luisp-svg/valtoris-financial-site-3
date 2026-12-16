import {useRef,useState} from 'react'
import type {OpportunityServiceVerticalOption} from './types'

export default function BoardVerticalPicker({verticals,value,onSelect}:{verticals:OpportunityServiceVerticalOption[];value:string;onSelect:(id:string)=>void}){
 const [query,setQuery]=useState('')
 const menu=useRef<HTMLDetailsElement>(null)
 const active=verticals.find(v=>v.id===value)
 const options=verticals.filter(v=>v.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
 return <details className="board-vertical-picker" ref={menu} onToggle={e=>{if(!e.currentTarget.open)setQuery('')}} onKeyDown={e=>{
  if(e.key==='Escape'&&menu.current){menu.current.open=false;menu.current.querySelector('summary')?.focus()}
 }}>
  <summary aria-label={'Board vertical: '+(active?.name||'Choose vertical')}>Vertical <strong>{active?.name||'Choose vertical'}</strong></summary>
  <div className="board-picker-options"><label>Find a vertical<input type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
  {options.map(option=><button key={option.id} type="button" aria-pressed={option.id===value} onClick={()=>{
   onSelect(option.id)
   if(menu.current){menu.current.open=false;menu.current.querySelector('summary')?.focus()}
  }}>{option.name}</button>)}{!options.length&&<p>No matching verticals.</p>}</div>
 </details>
}
