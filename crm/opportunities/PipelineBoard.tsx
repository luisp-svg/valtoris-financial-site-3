import {useRef,useState} from 'react'
import OpportunityLifecycleDialog from './OpportunityLifecycleDialog'
import VerticalStageLanes from './VerticalStageLanes'
import type {fetchMasterCatalog} from './masterPipelineApi'
import {createSupabaseBrowserClient} from '../../lib/supabase/client'
import {fetchOpportunityById,moveOpportunityStage,isOpportunityStageReloadFailure} from './opportunitiesApi'
import {stageRequiresLifecycleConfirmation} from './opportunityValidation'
import type {OpportunityDetail,OpportunityListItem} from './types'
import './pipelineBoard.css'

export default function PipelineBoard({items,catalog,verticalId,onChanged}:{
 items:readonly OpportunityListItem[];catalog:Awaited<ReturnType<typeof fetchMasterCatalog>>;verticalId:string;onChanged:()=>void
}){
 const {stages}=catalog
 const pipelines=catalog.pipelines.filter(p=>p.service_vertical_id===verticalId)
 const [pending,setPending]=useState<{opportunity:OpportunityDetail;stage:string}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('')
 const moving=useRef(false)
 async function requestMove(id:string,stageId:string){
  if(moving.current||pending)return
  const item=items.find(i=>i.id===id),destination=stages.find(s=>s.id===stageId)
  if(!item||item.service_vertical_id!==verticalId||!destination||destination.pipeline_id!==item.pipeline_id||item.stage_id===stageId)return
  moving.current=true;setBusy(true);setMessage('')
  try{
   const db=createSupabaseBrowserClient(),current=await fetchOpportunityById(db,id)
   if(!current)throw new Error('Record unavailable')
   if(current.service_vertical_id!==verticalId||current.stage_id!==item.stage_id||current.pipeline_id!==item.pipeline_id){setMessage('This opportunity changed. The board has been refreshed; check its stage before moving it.');onChanged?.();return}
   if(stageRequiresLifecycleConfirmation(destination)||current.status==='won'||current.status==='lost'){setPending({opportunity:current,stage:stageId});return}
   await moveOpportunityStage(db,id,stageId,[...stages],item.pipeline_id,{currentStageId:current.stage_id})
   setMessage(`Moved ${item.household?.display_name??item.title} to ${destination.name}.`);onChanged?.()
  }catch(error){setMessage(isOpportunityStageReloadFailure(error)?'Stage saved. Refreshing the board to confirm the latest record.':'The stage could not be changed. Refresh the board and try again, or open the opportunity.');if(isOpportunityStageReloadFailure(error))onChanged?.()}
  finally{moving.current=false;setBusy(false)}
 }
 return <div aria-label="Pipeline board" className="vertical-board">
  {message&&<p role="status">{message}</p>}
  {pipelines.length===0&&<p>No active pipeline is configured for this vertical.</p>}
  {pipelines.map(pipeline=><section key={pipeline.id}>
   <h2>{pipeline.name}</h2>
   <VerticalStageLanes name={pipeline.name} items={items.filter(i=>i.pipeline_id===pipeline.id && i.service_vertical_id===verticalId)}
    stages={stages.filter(s=>s.pipeline_id===pipeline.id)} disabled={busy||!!pending} onMove={requestMove}/>
  </section>)}
  {pending&&<OpportunityLifecycleDialog key={pending.opportunity.id+pending.stage} mode="move" opportunity={pending.opportunity} initialStageId={pending.stage} onCancel={()=>setPending(null)} onMoved={()=>{setPending(null);setMessage('Stage saved.');onChanged?.()}} onMovedReloadFailed={()=>{setPending(null);setMessage('Stage saved. Refreshing the board.');onChanged?.()}}/>}
 </div>
}
