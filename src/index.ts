// src/index.ts
// Public API for @schie/fluent-zpl
/* eslint-disable camelcase -- exposed GS1 type retains spec naming */

// Core API
export { Label } from './core/label.js';
export { ZPLProgram } from './core/program.js';
export type { ProgramOptions } from './core/program.js';
export { PrinterConfig } from './core/printer-config.js';
export type { PrinterConfigBuilderOptions } from './core/printer-config.js';

// Unit helpers
export { dot, inch, mm, toDots } from './_unit-helpers.js';

// Tagged template for parsing labels
export { label } from './label-template.js';

// Variable templates for stored ZPL
export { ZPLCompileError, ZPLTemplate } from './core/template.js';
export type {
  DataForFields,
  LabelTemplateJSON,
  TemplateCheck,
  TemplateData,
  TemplateDataFor,
  TemplateOptions,
  TemplateFields,
  TemplateValue,
  ZPLTryCompileResult,
} from './core/template.js';
export { ZPL_COMMAND_RULES, validateZPLTemplate } from './core/validation.js';
export type {
  ZPLArgumentRule,
  ZPLCommandIssue,
  ZPLCommandRule,
  ZPLDiagnostic,
  ZPLDiagnosticSpan,
  ZPLParsedCommand,
  ZPLValidationPolicy,
  ZPLValidationResult,
} from './core/validation.js';
export { generateDataType } from './core/template-codegen.js';
export { variable } from './core/variable.js';
export type { VariableSample } from './core/variable.js';

// Enums for values (not just types)
export {
  Barcode,
  Fill,
  FontFamily,
  Justify,
  MediaTracking,
  Mirror,
  Orientation,
  PrinterConfiguration,
  PrinterMode,
  QRErrorCorrection,
  RFIDBank,
  Units,
  DiagonalOrientation,
  Code128Mode,
} from './_types.js';

// Essential types for public API
export type {
  AddressBlockOpts,
  BarcodeCenteredOpts,
  BarcodeOpts,
  BoxOpts,
  CircleOpts,
  CaptionOpts,
  CharacterSet,
  CharacterSetOptions,
  DiagonalLineOpts,
  EllipseOpts,
  DPI,
  EPCOpts,
  GS1_128Opts,
  LabelOptions,
  PrinterConfigOpts,
  Position,
  QRCodeOpts,
  RFIDOpts,
  RFIDReadOpts,
  TextOpts,
} from './_types.js';

// Image-related types
export type { ImageCachedOpts, ImageInlineOpts } from './image/api.js';
export { DitherMode } from './image/encoder.js';
