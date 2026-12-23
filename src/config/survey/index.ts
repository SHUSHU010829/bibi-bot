import fs = require("fs");
import path = require("path");

import system = require("./system.json");
import logger = require("../../utils/logger");

export interface SurveySelectOption {
  value: string;
  label: string;
  emoji?: string;
}

export interface SurveySelectQuestion {
  id: string;
  label: string;
  placeholder?: string;
  min?: number;
  max?: number;
  required?: boolean;
  options: SurveySelectOption[];
}

export interface SurveyOpenQuestion {
  id: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  maxLength?: number;
}

export interface SurveyTemplate {
  id: string;
  title: string;
  intro: string;
  selectQuestions: SurveySelectQuestion[];
  openQuestions: SurveyOpenQuestion[];
}

const templates: Record<string, SurveyTemplate> = {};
const templatesDir = path.join(__dirname, "templates");
for (const file of fs.readdirSync(templatesDir)) {
  if (!file.endsWith(".json")) continue;
  const tpl: SurveyTemplate = require(path.join(templatesDir, file));
  if (!tpl?.id) {
    logger.warn(`survey template ${file} 缺少 id，已略過`);
    continue;
  }
  templates[tpl.id] = tpl;
}

const active = templates[system.activeTemplate];
if (!active) {
  logger.warn(
    `survey.activeTemplate "${system.activeTemplate}" 找不到對應模板，問卷將顯示無效`);
}

const survey = {
  ...system,
  templates,
  title: active?.title ?? "玩家問卷",
  intro: active?.intro ?? "",
  selectQuestions: active?.selectQuestions ?? [],
  openQuestions: active?.openQuestions ?? [],
};

export { survey };
