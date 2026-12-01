/**
 * [INPUT]: 依赖项目引用、授权设备平台、目标卡片、构建接口和共享弹窗。
 * [OUTPUT]: 提供三步构建引导、原生与 OCI 组合和确认时的自然语言要求。
 * [POS]: Release 内构建入口；只读版本，独立保存本次源码、要求和目标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Pencil, Play } from "lucide-react";
import { ErrorBox, Field, Status } from "@/components/common";
import { BuildTargetPicker, defaultTargetChoice, initialTarget, targetsForChoice, type TargetChoice } from "@/components/build-target-picker";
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

const stepNames=["source","targets","review"] as const;
type Step=(typeof stepNames)[number];
const questions={source:"wizard.sourceQuestion",targets:"buildGuide.targetsQuestion",review:"wizard.reviewQuestion"} as const;
const hints={source:"releaseFlow.sourceHint",targets:"buildGuide.targetsHint"} as const;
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
  const [step,setStep]=useState<Step>("source");
  const [returnToReview,setReturnToReview]=useState(false);
  const [source,setSource]=useState("");
  const [sourceDraft,setSourceDraft]=useState("");
  const draftValid = validSource(sourceDraft);
  const draftInvalid = !!sourceDraft && !draftValid;
  const sourceOptions = useMemo<ComboboxOption[]>(() => refs.data ? [
    ...refs.data.branches.map(ref => ({ value: ref.ref, label: ref.name, kind: "branch" as const })),
    ...refs.data.tags.map(ref => ({ value: ref.ref, label: ref.name, kind: "tag" as const })),
  ] : [], [refs.data]);
  const [choice,setChoice]=useState<TargetChoice>(initialTarget);
  const [additionalInstructions,setAdditionalInstructions]=useState("");
  const [dirty,setDirty]=useState(false);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState<Error>();
  const stepIndex=stepNames.indexOf(step);
  const available=release.status==="draft"&&canBuild;
  const targets=targetsForChoice(choice);
  const goal=t("wizard.goalBuildText");
  const instructions=additionalInstructions.trim();
  const fullGoal=instructions ? `${goal}\n\n${t("buildGuide.additionalHeading")}\n${instructions}` : goal;

  useEffect(()=>{
    if(!platforms.data||defaultApplied.current)return;
    defaultApplied.current=true;
    const defaults=defaultTargetChoice(defaultBuildPlatform(platforms.data));
    setChoice(current=>targetsTouched.current ? { ...current, nativeTargets: defaults.nativeTargets } : defaults);
  },[platforms.data]);
  useEffect(()=>{
    question.current?.focus({preventScroll:true});
    question.current?.closest('[data-modal-scroll]')?.scrollTo({top:0});
  },[step]);

  function valid(current:Step) {
    if(current==="source"&&!validSource(source))throw new LocalizedError("wizard.invalidRef");
    if(current==="targets"){
      if(!choice.enabled.native&&!choice.enabled.image)throw new LocalizedError("buildGuide.targetTypeRequired");
      if(choice.enabled.native){
        if(!platforms.data)throw new LocalizedError(platforms.loading?"buildGuide.devicesLoading":"buildGuide.devicesLoadFailed");
        if(!choice.nativeTargets.length)throw new LocalizedError("buildGuide.nativePlatformRequired");
        if(!targetsHaveDevices(targets,platforms.data))throw new LocalizedError("buildGuide.devicesInvalid");
      }
      if(choice.enabled.image&&!choice.imagePlatforms.length)throw new LocalizedError("buildGuide.imagePlatformRequired");
      if(!validBuildTargets(targets))throw new LocalizedError("releaseFlow.invalidTargets");
    }
    if(current==="review"&&bytes(fullGoal)>16000)throw new LocalizedError("buildGuide.instructionsTooLong");
  }
  function advance(){
    if(busy.current)return;
    try{valid(step);setError(undefined);setStep(returnToReview||step==="targets"?"review":"targets");setReturnToReview(false);}
    catch(error){setError(asError(error));}
  }
  function edit(next:"source"|"targets"){setReturnToReview(true);setError(undefined);setStep(next);}
  async function submit(){
    if(busy.current||!available)return;
    for(const current of stepNames){
      try{valid(current);}catch(error){setStep(current);setReturnToReview(current!=="review");setError(asError(error));return;}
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
    {step==="source" ? (
      <ModalClose asChild>
        <Button type="button" variant="ghost" disabled={pending}><ArrowLeft aria-hidden="true" />{t("common.cancel")}</Button>
      </ModalClose>
    ) : (
      <Button type="button" variant="ghost" disabled={pending} onClick={()=>{
        setReturnToReview(false);
        setError(undefined);
        setStep(step==="review"?"targets":"source");
      }}><ArrowLeft aria-hidden="true" />{t("wizard.back")}</Button>
    )}
    <span className="text-xs text-muted-foreground">{t("wizard.progress",{current:stepIndex+1,total:stepNames.length})}</span>
    <Button type="submit" form={formID} disabled={pending||(step==="source"&&!validSource(source))||(step==="review"&&!available)}>{pending?t("common.processing"):t(step==="review"?"buildGuide.confirm":returnToReview?"buildGuide.returnToReview":"wizard.continue")}{step==="review"?<Play />:<ArrowRight />}</Button>
  </div>;
  return <Modal open onOpenChange={open=>{if(!open)onClose();}} dismissible={!pending} initialFocus={question} size="wide" title={t("builds.start")} description={t("wizard.description")} footer={footer} navigation={
    <div className="guide-navigation"><div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"><strong>{project.name}</strong><span className="text-muted-foreground">{t("releaseFlow.version")} {release.version}</span></div>
      <ol className="wizard-steps" aria-label={t("redesign.wizardSteps")}>{stepNames.map((name,index)=><li key={name} aria-current={step===name?"step":undefined}><span className="wizard-step-dot">{index<stepIndex?<Check size={12} aria-hidden="true" />:index+1}</span>{t(`buildGuide.steps.${name}`)}</li>)}</ol>
    </div>
  }>
    <ErrorBox message={error} />
    {step==="source"&&<ErrorBox message={refs.error} />}
    {!available&&<p className="notice mb-5" role="status">{t("buildGuide.unavailable")}</p>}
    <form id={formID} noValidate data-dirty={dirty?"true":undefined} onSubmit={event=>{event.preventDefault();if(step==="review")void submit();else advance();}}>
      <h2 ref={question} tabIndex={-1} className={step==="review"?"wizard-question mb-3":"wizard-question"}>{t(questions[step])}</h2>
      {step!=="review"&&<p className="mb-6 mt-3 text-sm leading-6 text-muted-foreground">{t(hints[step])}</p>}
      <fieldset disabled={pending} className="min-w-0 border-0 p-0">
      {step==="source" && <>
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
      {step==="targets"&&<BuildTargetPicker choice={choice} platforms={platforms.data} managedMacSigning={!!project.signing_defaults?.macos}
        onChange={value=>{targetsTouched.current=true;setChoice(value);setDirty(true);}}
        platformNotice={platforms.loading||platforms.error||platforms.data?.length===0
          ? <div className="notice" role="status">{t(platforms.loading?"buildGuide.devicesLoading":platforms.error?"buildGuide.devicesLoadFailed":"buildGuide.devicesEmpty")}
              {platforms.error&&<Button type="button" variant="ghost" className="ml-2" onClick={platforms.reload}>{t("common.retry")}</Button>}
            </div>
          : choice.enabled.native && <p className="text-xs leading-5 text-muted-foreground">{t("buildGuide.devicesHint")}</p>} />}
      {step==="review"&&<>
        <dl className="wizard-review">
          {([
            {label:t("releaseFlow.source"),value:source,edit:"wizard.editSource",step:"source"},
            {label:t("releaseFlow.targets"),value:buildTargetSummary({selected_targets:targets.map(target=>target.key),target_requirements:targets}),edit:"buildGuide.editTargets",step:"targets"},
          ] as const).map(item=><div key={item.step}><dt>{item.label}</dt><dd>
            <span>{item.value}</span>
            <Button type="button" size="icon" variant="ghost" aria-label={t(item.edit)} onClick={()=>edit(item.step)}><Pencil /></Button>
          </dd></div>)}
        </dl>
        <div className="mt-5">
          <Field label={t("buildGuide.additionalInstructions")} hint={t("buildGuide.additionalHint")}>
            <Textarea name="additionalInstructions" aria-label={t("buildGuide.additionalInstructions")} rows={4}
              value={additionalInstructions} onChange={event=>{setAdditionalInstructions(event.target.value);setDirty(true);}}
              placeholder={t("buildGuide.additionalPlaceholder")} />
          </Field>
        </div>
        <p className="mt-5 text-xs leading-6 text-muted-foreground">{t("wizard.submitHint")}</p>
      </>}
      </fieldset>
    </form>
  </Modal>;
}
