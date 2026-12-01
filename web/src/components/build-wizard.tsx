/**
 * [INPUT]: 依赖项目引用、授权设备平台、目标卡片、构建接口和共享弹窗。
 * [OUTPUT]: 提供四步构建引导、引用确认和按目标汇总的自然语言要求。
 * [POS]: Release 内构建入口；只读版本，独立保存本次源码、要求和目标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Pencil, Play } from "lucide-react";
import { ErrorBox, Field, Status } from "@/components/common";
import { BuildTargetPicker, defaultTargetChoice, initialTarget, targetsForChoices, type TargetChoice } from "@/components/build-target-picker";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Modal, ModalClose } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { mutation } from "@/lib/api";
import { asError, LocalizedError } from "@/lib/errors";
import { useRepositoryRefs } from "@/lib/repository-refs";
import { defaultBuildPlatform, targetsHaveDevices, useBuildPlatforms } from "@/lib/build-platforms";
import { buildTargetSummary, validBuildTargets } from "@/lib/build-targets";
import { notify } from "@/lib/notify";
import { buildPath } from "@/lib/routes";
import { useRouter } from "@/lib/tenant";
import type { Build, Project, Release } from "@/lib/types";

type Step=0|1|2|3;
const stepNames=["source","goal","targets","review"] as const;
const questions=["wizard.sourceQuestion","wizard.goalQuestion","buildGuide.targetsQuestion","wizard.reviewQuestion"] as const;
const bytes=(value:string)=>new TextEncoder().encode(value).length;
const validSource = (value: string) =>
  !!value && value === value.trim() && bytes(value) <= 255 && !value.startsWith("-") && !/[\0\r\n]/.test(value);

export function BuildWizard({release,project,onClose,canBuild=true}:{release:Release;project:Project;onClose:()=>void;canBuild?:boolean}) {
  const {t}=useUI();
  const router=useRouter();
  const formID=useId();
  const sourceID=useId();
  const question=useRef<HTMLHeadingElement>(null);
  const busy=useRef(false);
  const refs=useRepositoryRefs(project.id);
  const platforms=useBuildPlatforms(project.id);
  const targetsTouched=useRef(false);
  const defaultApplied=useRef(false);
  const [step,setStep]=useState<Step>(0);
  const [returnToReview,setReturnToReview]=useState(false);
  const [source,setSource]=useState("");
  const [sourceDraft,setSourceDraft]=useState("");
  const draftValid = validSource(sourceDraft);
  const draftInvalid = !!sourceDraft && !draftValid;
  const sourceOptions = useMemo<ComboboxOption[]>(() => refs.data ? [
    ...refs.data.branches.map(ref => ({ value: ref.ref, label: ref.name, kind: "branch" as const })),
    ...refs.data.tags.map(ref => ({ value: ref.ref, label: ref.name, kind: "tag" as const })),
  ] : [], [refs.data]);
  const [choices,setChoices]=useState<TargetChoice[]>([initialTarget]);
  const [customGoal,setCustomGoal]=useState("");
  const [goalTemplate,setGoalTemplate]=useState<""|"Build"|"Custom">("");
  const [additionalInstructions,setAdditionalInstructions]=useState("");
  const [dirty,setDirty]=useState(false);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState<Error>();
  const [showInstructions,setShowInstructions]=useState(false);
  const available=release.status==="draft"&&canBuild;
  const targets=targetsForChoices(choices);
  const goal=goalTemplate==="Build"?t("wizard.goalBuildText"):customGoal;
  const instructions=additionalInstructions.trim();
  const targetInstructions = choices.filter(choice => choice.instructions.trim()).map(choice => ({
    id: choice.id,
    keys: targetsForChoices([choice]).map(target => target.key).join(", "),
    text: choice.instructions.trim(),
  }));
  const targetInstructionsText = targetInstructions.map(({ keys, text }) => `${keys}\n${text}`).join("\n\n");
  const goalWithTargets = targetInstructionsText
    ? `${goal.trim()}\n\n${t("buildGuide.targetRequirementsHeading")}\n${targetInstructionsText}`
    : goal;
  const fullGoal = instructions ? [goalWithTargets.trim(), `${t("buildGuide.additionalHeading")}\n${instructions}`].join("\n\n") : goalWithTargets;

  useEffect(()=>{
    if(!platforms.data||defaultApplied.current||targetsTouched.current)return;
    defaultApplied.current=true;
    setChoices([defaultTargetChoice(defaultBuildPlatform(platforms.data))]);
  },[platforms.data]);
  useEffect(()=>{
    question.current?.focus({preventScroll:true});
    question.current?.closest('[data-modal-scroll]')?.scrollTo({top:0});
  },[step]);

  function valid(current:Step) {
    if(current===0&&!validSource(source))throw new LocalizedError("wizard.invalidRef");
    if(current===1&&(!goal.trim()||bytes(goal)>16000))throw new LocalizedError("wizard.invalidGoal");
    if(current===2&&(choices.some(choice=>choice.kind==="native"&&!choice.targets.length)||!validBuildTargets(targets)))throw new LocalizedError("releaseFlow.invalidTargets");
    if(current===2&&targets.some(target=>target.kind==="native")){
      if(!platforms.data)throw new LocalizedError(platforms.loading?"buildGuide.devicesLoading":"buildGuide.devicesLoadFailed");
      if(!targetsHaveDevices(targets,platforms.data))throw new LocalizedError("buildGuide.devicesInvalid");
    }
    if(current===2&&bytes(goalWithTargets)>16000)throw new LocalizedError("buildGuide.instructionsTooLong");
    if(current===3&&bytes(fullGoal)>16000)throw new LocalizedError("buildGuide.instructionsTooLong");
  }
  function advance(){
    if(busy.current)return;
    try{valid(step);setError(undefined);setStep(returnToReview?3:(step+1) as Step);setReturnToReview(false);}
    catch(error){setError(asError(error));}
  }
  function edit(next:Step){setReturnToReview(true);setError(undefined);setStep(next);}
  async function submit(){
    if(busy.current||!available)return;
    for(const current of [0,1,2,3] as const){
      try{valid(current);}catch(error){setStep(current);setReturnToReview(current!==3);if(current===3)setShowInstructions(true);setError(asError(error));return;}
    }
    busy.current=true;setPending(true);setError(undefined);
    try{
      const build=await mutation<Build>(`/releases/${release.id}/builds`,{
        ref:source,goal:fullGoal,target_requirements:targets,targets:targets.map(target=>target.key),parameters:{},
      });
      document.getElementById(formID)?.removeAttribute("data-dirty");setDirty(false);
      notify.success(t("common.operationSucceeded"));
      onClose();router.push(buildPath(release.project_slug,build.number,release.id));
    }catch(error){setError(asError(error));}
    finally{busy.current=false;setPending(false);}
  }
  const footer=<div className="guide-actions">
    {step===0 ? (
      <ModalClose asChild>
        <Button type="button" variant="ghost" disabled={pending}><ArrowLeft aria-hidden="true" />{t("common.cancel")}</Button>
      </ModalClose>
    ) : (
      <Button type="button" variant="ghost" disabled={pending} onClick={()=>{
        setReturnToReview(false);
        setError(undefined);
        setStep((step-1) as Step);
      }}><ArrowLeft aria-hidden="true" />{t("wizard.back")}</Button>
    )}
    <span className="text-xs text-muted-foreground">{t("wizard.progress",{current:step+1,total:4})}</span>
    <Button type="submit" form={formID} disabled={pending||(step===0&&!validSource(source))||(step===3&&!available)}>{pending?t("common.processing"):t(step===3?"buildGuide.confirm":returnToReview?"buildGuide.returnToReview":"wizard.continue")}{step===3?<Play />:<ArrowRight />}</Button>
  </div>;
  return <Modal open onOpenChange={open=>{if(!open)onClose();}} dismissible={!pending} initialFocus={question} size="wide" title={t("builds.start")} description={t("wizard.description")} footer={footer} navigation={
    <div className="guide-navigation"><div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"><strong>{project.name}</strong><span className="text-muted-foreground">Release {release.version}</span></div>
      <ol className="wizard-steps" aria-label={t("redesign.wizardSteps")}>{stepNames.map((name,index)=><li key={name} aria-current={step===index?"step":undefined}><span className="wizard-step-dot">{index<step?<Check size={12} aria-hidden="true" />:index+1}</span>{t(`buildGuide.steps.${name}`)}</li>)}</ol>
    </div>
  }>
    <ErrorBox message={error} />
    {step===0&&<ErrorBox message={refs.error} />}
    {!available&&<p className="notice mb-5" role="status">{t("buildGuide.unavailable")}</p>}
    <form id={formID} noValidate data-dirty={dirty?"true":undefined} onSubmit={event=>{event.preventDefault();if(step===3)void submit();else advance();}}>
      <h2 ref={question} tabIndex={-1} className="wizard-question">{t(questions[step])}</h2>
      <p className="mb-6 mt-3 text-sm leading-6 text-muted-foreground">{t(["releaseFlow.sourceHint","wizard.goalInputHint","buildGuide.targetsHint","wizard.reviewHint"][step])}</p>
      <fieldset disabled={pending} className="min-w-0 border-0 p-0">
      {step===0 && <>
        <div className="grid min-w-0 gap-2">
          <label htmlFor={sourceID} className="text-sm font-medium">{t("releaseFlow.source")}</label>
          <Combobox id={sourceID} aria-label={t("releaseFlow.source")} name="ref" value={source} draft={sourceDraft} maxLength={255} required
            aria-invalid={draftInvalid || undefined} aria-describedby={draftInvalid ? `${sourceID}-error` : undefined}
            onDraftChange={value=>{setSourceDraft(value);setSource("");setDirty(true);}}
            onValueChange={value=>{setSource(value);setSourceDraft(value);setDirty(true);setError(undefined);}}
            options={sourceOptions} defaultRef={refs.data?.default_ref} canUseDraft={draftValid}
            loading={refs.loading} error={!!refs.error} placeholder={t("wizard.searchRefs")}
            labels={{
              all: t("buildGuide.allRefs"), branch: t("wizard.branch"), tag: t("wizard.tag"),
              category: t("wizard.sourceCategory"), defaultBranch: t("wizard.defaultBranch"),
              useDraft: t("buildGuide.useRef"), empty: t("wizard.noRefs"),
              loading: t("buildGuide.refsLoading"), error: t("common.requestFailed"),
            }} />
          {draftInvalid && <p id={`${sourceID}-error`} className="text-xs text-destructive">{t("wizard.invalidRef")}</p>}
        </div>
        <div role="status">
          {refs.loading && <div className="guide-refs-loading">
            <span aria-hidden="true"><Status value="running" label={t("buildGuide.refsLoading")} /></span>
            <div>
              <p className="font-medium">{t("buildGuide.refsLoading")}</p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("buildGuide.refsLoadingHint")}</p>
            </div>
          </div>}
        </div>
        {refs.error && <Button type="button" variant="ghost" className="mt-3" onClick={refs.reload}>{t("common.retry")}</Button>}
      </>}
      {step===1&&<div className="space-y-5"><fieldset className="guide-options"><legend className="sr-only">{t("releaseFlow.buildGoal")}</legend>
        {(["Build","Custom"] as const).map(template=><label key={template} className="wizard-choice" data-selected={goalTemplate===template}><input type="radio" name="goal-template" checked={goalTemplate===template} onChange={()=>{setGoalTemplate(template);setDirty(true);}} /><span>{t(`wizard.goal${template}`)}</span></label>)}
      </fieldset>
        {goalTemplate==="Custom"&&<Field label={t("releaseFlow.buildGoal")}>
          <Textarea name="goal" aria-label={t("releaseFlow.buildGoal")} required value={customGoal} maxLength={16000} onChange={event=>{setCustomGoal(event.target.value);setDirty(true);}} placeholder={t("releaseFlow.goalPlaceholder")} />
        </Field>}
      </div>}
      {step===2&&<>
        <p className="mb-4 text-xs leading-5 text-muted-foreground">{t("buildGuide.devicesHint")}</p>
        {(platforms.loading||platforms.error||platforms.data?.length===0)&&<div className="notice mb-4" role="status">{t(platforms.loading?"buildGuide.devicesLoading":platforms.error?"buildGuide.devicesLoadFailed":"buildGuide.devicesEmpty")}
          {platforms.error&&<Button type="button" variant="ghost" className="ml-2" onClick={platforms.reload}>{t("common.retry")}</Button>}
        </div>}
        <BuildTargetPicker choices={choices} platforms={platforms.data} managedMacSigning={!!project.signing_defaults?.macos}
          onChange={value=>{targetsTouched.current=true;setChoices(value);setDirty(true);}} />
      </>}
      {step===3&&<>
        <dl className="wizard-review">
          <div><dt>{t("projects.project")} / Release</dt><dd>{project.name} · {release.version}</dd></div>
          {[
            {label:t("releaseFlow.source"),value:source,edit:"wizard.editSource",step:0 as Step},
            {label:t("releaseFlow.buildGoal"),value:goal,edit:"buildGuide.editGoal",step:1 as Step},
            {label:t("releaseFlow.targets"),value:buildTargetSummary({selected_targets:targets.map(target=>target.key),target_requirements:targets}),edit:"buildGuide.editTargets",step:2 as Step},
          ].map(item=><div key={item.step}><dt>{item.label}</dt><dd>
            <div>
              <span>{item.value}</span>
              {item.step===2&&targetInstructions.length>0&&<ul className="mt-3 space-y-3">
                {targetInstructions.map(({id,keys,text})=><li key={id}>
                  <span className="text-xs font-medium text-muted-foreground">{keys}</span>
                  <p>{text}</p>
                </li>)}
              </ul>}
            </div>
            <Button type="button" size="icon" variant="ghost" aria-label={t(item.edit)} onClick={()=>edit(item.step)}><Pencil /></Button>
          </dd></div>)}
        </dl>
        <details className="wizard-advanced mt-5" open={showInstructions} onToggle={event=>setShowInstructions(event.currentTarget.open)}>
          <summary>{t("wizard.advanced")}</summary>
          <div className="mt-4">
            <Field label={t("buildGuide.additionalInstructions")}>
              <Textarea name="additionalInstructions" aria-label={t("buildGuide.additionalInstructions")}
                value={additionalInstructions} onChange={event=>{setAdditionalInstructions(event.target.value);setDirty(true);}}
                placeholder={t("buildGuide.additionalPlaceholder")} />
              <p className="mt-2 text-xs text-muted-foreground">{t("buildGuide.additionalHint")}</p>
            </Field>
          </div>
        </details>
        <p className="mt-5 text-xs leading-6 text-muted-foreground">{t("wizard.submitHint")}</p>
      </>}
      </fieldset>
    </form>
  </Modal>;
}
