import {useEffect,useRef,useState} from 'react'
import {DndContext,DragOverlay,MouseSensor,TouchSensor,pointerWithin,useDraggable,useDroppable,useSensor,useSensors} from '@dnd-kit/core'
import {useNavigate} from 'react-router-dom'
import HorizontalScroll from '../components/ui/HorizontalScroll'
import {crmOpportunityPath} from '../../constants/routes'
import {createMasterStageCatalog,MASTER_COLUMNS} from './masterPipelineModel'
import {getOpportunityHouseholdLabel} from './opportunitiesApi'
import type {OpportunityListItem,OpportunityStageOption} from './types'

type Client={id:string;label:string;items:OpportunityListItem[]}
type Action=(client:Client,destination?:string)=>void
function Card({client,stages,stage,disabled,act}:{client:Client;stages:OpportunityStageOption[];stage:string;disabled:boolean;act:Action}){
 const drag=useDraggable({id:client.id,data:{client},disabled})
 return <li ref={drag.setNodeRef} className="vertical-client" data-dragging={drag.isDragging}>
  <button type="button" ref={drag.setActivatorNodeRef} {...drag.attributes} {...drag.listeners} className="vertical-name" onClick={()=>act(client)}>{client.label}</button>
  <label className="vertical-move"><span aria-hidden="true">⇄</span><select aria-label={'Move '+client.label+' to'} value="" disabled={disabled} onChange={e=>act(client,e.target.value)}>
   <option value="" disabled>Move to…</option>{stages.filter(s=>s.id!==stage).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
 </li>
}
function Lane({stage,rows,stages,act,disabled}:{stage:OpportunityStageOption;rows:OpportunityListItem[];stages:OpportunityStageOption[];act:Action;disabled:boolean}){
 const drop=useDroppable({id:stage.id,disabled})
 const clients=new Map<string,Client>()
 for(const item of rows){
  const client=clients.get(item.household_id)??{id:stage.id+':'+item.household_id,label:getOpportunityHouseholdLabel(item),items:[]}
  client.items.push(item);clients.set(item.household_id,client)
 }
 return <section ref={drop.setNodeRef} className="vertical-lane" data-over={drop.isOver} aria-label={stage.name}>
  <h4>{stage.name}<span aria-label={rows.length+' opportunities'}>{rows.length}</span></h4>
  <ul>{[...clients.values()].map(client=><Card key={client.id} client={client} stages={stages} stage={stage.id} act={act} disabled={disabled}/>)}</ul>
 </section>
}
export default function VerticalStageLanes({name,items,stages,disabled,onMove}:{name:string;items:OpportunityListItem[];stages:OpportunityStageOption[];disabled:boolean;onMove:(id:string,stage:string)=>Promise<void>}){
 const navigate=useNavigate()
 const [choice,setChoice]=useState<{client:Client;destination?:string}|null>(null)
 const [dragName,setDragName]=useState('')
 const dialog=useRef<HTMLDialogElement>(null)
 useEffect(()=>{if(choice && !dialog.current?.open)dialog.current?.showModal()},[choice])
 const sensors=useSensors(useSensor(MouseSensor,{activationConstraint:{distance:6}}),useSensor(TouchSensor,{activationConstraint:{delay:230,tolerance:6}}))
 const catalog=createMasterStageCatalog(stages)
 const bands:Array<{key:string;stages:OpportunityStageOption[]}>=[]
 for(const stage of stages){
  const key=catalog.columnFor(stage),last=bands[bands.length-1]
  if(last?.key===key)last.stages.push(stage);else bands.push({key,stages:[stage]})
 }
 function perform(item:OpportunityListItem,destination?:string){setChoice(null);if(destination)void onMove(item.id,destination);else navigate(crmOpportunityPath(item.id))}
 const act:Action=(client,destination)=>{if(client.items.length===1)perform(client.items[0],destination);else setChoice({client,destination})}
 return <><DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={e=>setDragName(e.active.data.current?.client.label||'')} onDragCancel={()=>setDragName('')} onDragEnd={e=>{
  setDragName('');const client=e.active.data.current?.client as Client|undefined
  if(client&&e.over&&String(e.over.id)!==client.items[0].stage_id)act(client,String(e.over.id))
 }}>
 <HorizontalScroll className="vertical-track" label={name+' stages'}>{bands.map(band=><section className="vertical-band" data-group={band.key} key={band.stages[0].id}>
  <h3>{MASTER_COLUMNS.find(([key])=>key===band.key)?.[1]}</h3><div className="vertical-lanes">{band.stages.map(stage=><Lane key={stage.id} stage={stage} stages={stages} rows={items.filter(item=>item.stage_id===stage.id)} disabled={disabled} act={act}/>)}</div>
 </section>)}</HorizontalScroll><DragOverlay>{dragName&&<div className="vertical-overlay">{dragName}</div>}</DragOverlay></DndContext>
 {choice&&<dialog ref={dialog} aria-label="Choose opportunity" className="vertical-choice" onCancel={()=>setChoice(null)}><strong>Choose the opportunity for {choice.client.label}</strong>{choice.client.items.map(item=><button type="button" key={item.id} onClick={()=>perform(item,choice.destination)}>{item.title} · {item.id.slice(-8)}</button>)}<button onClick={()=>setChoice(null)}>Cancel</button></dialog>}
 </>
}
