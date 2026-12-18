import { KeyChord, KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import * as nls from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationPropertySchema, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IExtensionManagementService, IGlobalExtensionEnablementService } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { KeybindingWeight, KeybindingsRegistry } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ICodeEditor } from '../../../browser/editorBrowser.js';
import { EditorContributionInstantiation, ServicesAccessor, registerEditorContribution } from '../../../browser/editorExtensions.js';
import { ICodeEditorService } from '../../../browser/services/codeEditorService.js';
import { EditorContextKeys } from '../../../common/editorContextKeys.js';
import { IEditorContribution } from '../../../common/editorCommon.js';
import { ILanguageConfigurationService } from '../../../common/languages/languageConfigurationRegistry.js';
import { defaultVimHandleKeys } from '../common/config.js';
import { VimController, VimEscapeCommandId } from './vimController.js';

// List/tree widgets evaluate keybinding when-clauses against their own
// context scope, which chains to the workbench root — never to any editor's
// scope. `vim.active` is editor-scoped (VimController is an editor
// contribution and binds its keys to the editor-scoped IContextKeyService),
// so it is invisible from a focused list and rules gated on it never match.
// `vimcode.enabled` is set on the root context so it is visible in every scope.
// Gate vimcode's own keybindings on this vimcode-owned key. VimController also
// mirrors the shared `vim.enabled` context while vimcode is active for
// VSCodeVim-compatible when-clauses, but the default disabled startup path must
// not depend on or write that shared key.
const VimCodeEnabledContext = ContextKeyExpr.has('vimcode.enabled');
const VimActiveListFocusContext = ContextKeyExpr.and(
	VimCodeEnabledContext,
	ContextKeyExpr.has('listFocus'),
	ContextKeyExpr.not('inputFocus')
);
const VimActiveNavigableListFocusContext = ContextKeyExpr.and(
	VimActiveListFocusContext,
	ContextKeyExpr.has('listSupportsKeyboardNavigation')
);
const VimActiveNormalContext = ContextKeyExpr.and(
	VimCodeEnabledContext,
	ContextKeyExpr.has('vim.active'),
	ContextKeyExpr.has('vim.normal')
);
const VimActiveNormalNotebookInputContext = ContextKeyExpr.and(
	VimActiveNormalContext,
	ContextKeyExpr.has('inputFocus'),
	ContextKeyExpr.has('notebookEditorFocused')
);

function remappingSchema(description: string): IConfigurationPropertySchema {
	return {
		type: 'array',
		default: [],
		scope: ConfigurationScope.APPLICATION,
		description,
		items: {
			type: 'object',
			properties: {
				before: {
					type: 'array',
					items: { type: 'string' },
					description: nls.localize('vim.remap.before', "Input key sequence, using VSCodeVim key notation."),
				},
				after: {
					type: 'array',
					items: { type: 'string' },
					description: nls.localize('vim.remap.after', "Output key sequence, using VSCodeVim key notation."),
				},
				commands: {
					type: 'array',
					description: nls.localize('vim.remap.commands', "VS Code commands or Vim command-line commands to run."),
				},
				when: {
					type: 'string',
					description: nls.localize('vim.remap.when', "VS Code when-clause expression that must be true for this remapping to be active."),
				},
				silent: { type: 'boolean' },
				recursive: { type: 'boolean' },
			},
		},
	};
}

function registerVimListKeybindings(): void {
	const weight = KeybindingWeight.WorkbenchContrib + 50;
	KeybindingsRegistry.registerKeybindingRule({ id: 'list.focusFirst', weight, when: VimActiveListFocusContext, primary: KeyChord(KeyCode.KeyG, KeyCode.KeyG) });
	KeybindingsRegistry.registerKeybindingRule({ id: 'list.collapse', weight, when: VimActiveListFocusContext, primary: KeyCode.KeyH });
	KeybindingsRegistry.registerKeybindingRule({ id: 'list.focusDown', weight, when: VimActiveListFocusContext, primary: KeyCode.KeyJ });
	KeybindingsRegistry.registerKeybindingRule({ id: 'list.focusUp', weight, when: VimActiveListFocusContext, primary: KeyCode.KeyK });
	KeybindingsRegistry.registerKeybindingRule({ id: 'list.select', weight, when: VimActiveListFocusContext, primary: KeyCode.KeyL });
	KeybindingsRegistry.registerKeybindingRule({ id: 'list.toggleExpand', weight, when: VimActiveListFocusContext, primary: KeyCode.KeyO });
	KeybindingsRegistry.registerKeybindingRule({ id: 'list.toggleKeyboardNavigation', weight, when: VimActiveNavigableListFocusContext, primary: KeyCode.Slash });
	KeybindingsRegistry.registerKeybindingRule({
		id: 'list.focusPageDown',
		weight,
		when: VimActiveListFocusContext,
		primary: KeyMod.CtrlCmd | KeyCode.KeyD,
		mac: { primary: KeyMod.WinCtrl | KeyCode.KeyD },
	});
	KeybindingsRegistry.registerKeybindingRule({
		id: 'list.focusPageUp',
		weight,
		when: VimActiveListFocusContext,
		primary: KeyMod.CtrlCmd | KeyCode.KeyU,
		mac: { primary: KeyMod.WinCtrl | KeyCode.KeyU },
	});
	KeybindingsRegistry.registerKeybindingRule({ id: 'list.focusLast', weight, when: VimActiveListFocusContext, primary: KeyMod.Shift | KeyCode.KeyG });
}

function registerVimCompletionKeybindings(): void {
	const weight = KeybindingWeight.WorkbenchContrib + 50;
	for (const modeContext of [ContextKeyExpr.has('vim.insert'), ContextKeyExpr.equals('vim.mode', 'Replace')]) {
		for (const [visibleContext, nextCommand, previousCommand] of [
			[ContextKeyExpr.has('suggestWidgetVisible'), 'selectNextSuggestion', 'selectPrevSuggestion'],
			[ContextKeyExpr.has('parameterHintsVisible'), 'showNextParameterHint', 'showPrevParameterHint'],
		] as const) {
			const when = ContextKeyExpr.and(VimCodeEnabledContext, ContextKeyExpr.has('vim.active'), modeContext, visibleContext);
			KeybindingsRegistry.registerKeybindingRule({
				id: nextCommand,
				weight,
				when,
				primary: KeyMod.CtrlCmd | KeyCode.KeyN,
				mac: { primary: KeyMod.WinCtrl | KeyCode.KeyN },
			});
			KeybindingsRegistry.registerKeybindingRule({
				id: previousCommand,
				weight,
				when,
				primary: KeyMod.CtrlCmd | KeyCode.KeyP,
				mac: { primary: KeyMod.WinCtrl | KeyCode.KeyP },
			});
		}
	}
}

function registerVimNotebookKeybindings(): void {
	const weight = KeybindingWeight.WorkbenchContrib + 50;
	KeybindingsRegistry.registerKeybindingRule({
		id: 'notebook.cell.quitEdit',
		weight,
		when: ContextKeyExpr.and(
			VimActiveNormalNotebookInputContext,
			ContextKeyExpr.not('editorHasSelection'),
			ContextKeyExpr.not('editorHoverVisible')
		),
		primary: KeyCode.Escape,
	});
	KeybindingsRegistry.registerKeybindingRule({
		id: 'notebook.focusNextEditor',
		weight,
		when: ContextKeyExpr.and(
			VimActiveNormalNotebookInputContext,
			ContextKeyExpr.has('editorTextFocus'),
			ContextKeyExpr.notEquals('notebookEditorCursorAtBoundary', 'none'),
			ContextKeyExpr.notEquals('notebookEditorCursorAtBoundary', 'top')
		),
		primary: KeyCode.KeyJ,
	});
	KeybindingsRegistry.registerKeybindingRule({
		id: 'notebook.focusPreviousEditor',
		weight,
		when: ContextKeyExpr.and(
			VimActiveNormalNotebookInputContext,
			ContextKeyExpr.has('editorTextFocus'),
			ContextKeyExpr.notEquals('notebookEditorCursorAtBoundary', 'bottom'),
			ContextKeyExpr.notEquals('notebookEditorCursorAtBoundary', 'none')
		),
		primary: KeyCode.KeyK,
	});
}

registerVimListKeybindings();
registerVimCompletionKeybindings();
registerVimNotebookKeybindings();

// Esc while Vim wants it: any mode but (Helix) normal, or a pending command (`vim.mode`
// then ends in `+`). The modal editor part dispatches Escape in the capture phase,
// before the editor sees the key, whenever it resolves to
// `workbench.action.closeModalEditor` (EditorContrib - 1 while an editor has focus), so
// Esc in any modal editor (settings.json opened modal, say) closed it instead of leaving
// insert mode or cancelling `d`. Ranking above it makes Escape
// resolve here; Vim then handles the keydown as usual (vimController
// shouldLetNativeKeybindingHandle does not yield to this command). The command itself
// runs only if the key reaches the workbench dispatcher anyway, and gives Vim the Esc.
// Normal mode with nothing pending leaves Escape to the modal and everything else.
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: VimEscapeCommandId,
			title: nls.localize2('vim.escape', "Escape to Vim Normal Mode"),
			category: nls.localize2('vim.category', "Vim"),
			f1: false,
			keybinding: {
				primary: KeyCode.Escape,
				weight: KeybindingWeight.EditorContrib,
				when: ContextKeyExpr.and(
					VimCodeEnabledContext,
					EditorContextKeys.editorTextFocus,
					ContextKeyExpr.has('vim.active'),
					ContextKeyExpr.notEquals('vim.mode', 'Normal'),
					ContextKeyExpr.notEquals('vim.mode', 'HelixNormal'),
				),
			},
		});
	}

	run(accessor: ServicesAccessor): Promise<void> | undefined {
		const editor = accessor.get(ICodeEditorService).getFocusedCodeEditor();
		return editor?.getContribution<VimController>(VimController.ID)?.runRemapCommand({ after: ['<Esc>'] }, 'vim.remap');
	}
});

// A VSCodeVim `vim.statusBarColors.*` entry: a background color string, or a
// `[background, foreground]` pair.
function statusBarColorSchema(description: string, defaultValue: [string, string]): IConfigurationPropertySchema {
	return {
		type: ['string', 'array'],
		default: defaultValue,
		scope: ConfigurationScope.APPLICATION,
		description,
	};
}

const vimConfigurationProperties: Record<string, IConfigurationPropertySchema> = {
	'vim.enabled': {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.enabled', "Enable vimcode's built-in Vim key handling."),
	},
	'vim.useSystemClipboard': {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.useSystemClipboard', "Use system clipboard for the unnamed register."),
	},
	'vim.leader': {
		type: 'string',
		default: '\\',
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.leader', "Leader key used by VSCodeVim-compatible remappings."),
	},
	'vim.useCtrlKeys': {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.useCtrlKeys', "Enable Vim Ctrl key commands that override common VS Code operations."),
	},
	'vim.hlsearch': {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.hlsearch', "Keep search matches highlighted after the search ends, until ':noh' clears them."),
	},
	'vim.debugUndo': {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.debugUndo', "Log vimcode undo transaction and VS Code undo/redo synchronization details."),
	},
	'vim.debugVisual': {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.debugVisual', "Log vimcode mouse-selection and visual-mode synchronization decisions."),
	},
	'vim.timeout': {
		type: 'number',
		default: 1000,
		minimum: 0,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.timeout', "Timeout in milliseconds for remapped key sequences."),
	},
	'vim.textwidth': {
		type: 'number',
		default: 0,
		minimum: 0,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.textwidth', "Line width used by the gq/gw format operators ('textwidth'). 0 uses the first editor.rulers column when one is set, and 79 otherwise (Vim's 'textwidth'=0 fallback)."),
	},
	'vim.startofline': {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.startofline', "Move G, gg, H, M, L, Ctrl+D, Ctrl+U, Ctrl+F and Ctrl+B to the first non-blank character of the line instead of keeping the column ('startofline')."),
	},
	'vim.visualMultilineInsert': {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.visualMultilineInsert', "Use VSCodeVim-compatible multi-cursor insertion for I/A in Visual and Visual Line modes."),
	},
	'vim.insertModeCtrlVAsPaste': {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.insertModeCtrlVAsPaste', "Use VS Code's native paste command for Ctrl+V in Insert mode instead of Vim literal insertion."),
	},
	'vim.highlightedyank.enable': {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.highlightedyank.enable', "Enable highlighting when yanking."),
	},
	'vim.highlightedyank.color': {
		type: 'string',
		default: 'rgba(250, 240, 170, 0.5)',
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.highlightedyank.color', "Background color of yanked text. The color must not be opaque so as not to hide underlying decorations."),
	},
	'vim.highlightedyank.textColor': {
		type: 'string',
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.highlightedyank.textColor', "Foreground color of yanked text."),
	},
	'vim.highlightedyank.duration': {
		type: 'number',
		default: 200,
		minimum: 1,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.highlightedyank.duration', "Duration in milliseconds of the yank highlight."),
	},
	'vim.statusBarColorControl': {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.statusBarColorControl', "Allow vimcode to change the status bar color based on the current Vim mode."),
	},
	// VSCodeVim `vim.statusBarColors.*`: either a background color string or a
	// `[background, foreground]` pair. Defaults match VSCodeVim exactly
	// (including the odd 5-digit `#00000` Replace default).
	'vim.statusBarColors.normal': statusBarColorSchema(nls.localize('vim.statusBarColors.normal', "Status bar color when in Normal mode."), ['#005f5f', '#ffffff']),
	'vim.statusBarColors.insert': statusBarColorSchema(nls.localize('vim.statusBarColors.insert', "Status bar color when in Insert mode."), ['#5f0000', '#ffffff']),
	'vim.statusBarColors.visual': statusBarColorSchema(nls.localize('vim.statusBarColors.visual', "Status bar color when in Visual mode."), ['#5f00af', '#ffffff']),
	'vim.statusBarColors.visualline': statusBarColorSchema(nls.localize('vim.statusBarColors.visualline', "Status bar color when in VisualLine mode."), ['#005f87', '#ffffff']),
	'vim.statusBarColors.visualblock': statusBarColorSchema(nls.localize('vim.statusBarColors.visualblock', "Status bar color when in VisualBlock mode."), ['#86592d', '#ffffff']),
	'vim.statusBarColors.replace': statusBarColorSchema(nls.localize('vim.statusBarColors.replace', "Status bar color when in Replace mode."), ['#00000', '#ffffff']),
	'vim.statusBarColors.commandlineinprogress': statusBarColorSchema(nls.localize('vim.statusBarColors.commandlineinprogress', "Status bar color when in CommandLineInProgress mode."), ['#007acc', '#ffffff']),
	'vim.statusBarColors.searchinprogressmode': statusBarColorSchema(nls.localize('vim.statusBarColors.searchinprogressmode', "Status bar color when in SearchInProgress mode."), ['#007acc', '#ffffff']),
	'vim.replaceWithRegister': {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.replaceWithRegister', "Enable VSCodeVim ReplaceWithRegister (`gr{motion}` / `grr` / visual `gr`) instead of the `gr` LSP bindings."),
	},
	'vim.easymotion': {
		type: 'boolean',
		// Deliberate divergence from VSCodeVim (default false); see
		// [defaultVimConfiguration.easymotion].
		default: true,
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.easymotion', "Enable VSCodeVim-compatible EasyMotion commands."),
	},
	'vim.easymotionKeys': {
		type: 'string',
		default: 'hklyuiopnm,qwertzxcvbasdgjf;',
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.easymotionKeys', "Keys used to label EasyMotion targets."),
	},
	'vim.easymotionJumpToAnywhereRegex': {
		type: 'string',
		default: '\\b[A-Za-z0-9]|[A-Za-z0-9]\\b|_.|#.|[a-z][A-Z]',
		scope: ConfigurationScope.APPLICATION,
		description: nls.localize('vim.easymotionJumpToAnywhereRegex', "Regular expression used by EasyMotion jump-to-anywhere commands."),
	},
	'vim.handleKeys': {
		type: 'object',
		default: defaultVimHandleKeys,
		scope: ConfigurationScope.APPLICATION,
		additionalProperties: { type: 'boolean' },
		description: nls.localize('vim.handleKeys', "Override whether vimcode handles individual keys, using VSCodeVim key notation."),
	},
	'vim.normalModeKeyBindings': remappingSchema(nls.localize('vim.normalModeKeyBindings', "Recursive key remappings in Normal mode.")),
	'vim.normalModeKeyBindingsNonRecursive': remappingSchema(nls.localize('vim.normalModeKeyBindingsNonRecursive', "Non-recursive key remappings in Normal mode.")),
	'vim.insertModeKeyBindings': remappingSchema(nls.localize('vim.insertModeKeyBindings', "Recursive key remappings in Insert mode.")),
	'vim.insertModeKeyBindingsNonRecursive': remappingSchema(nls.localize('vim.insertModeKeyBindingsNonRecursive', "Non-recursive key remappings in Insert mode.")),
	'vim.visualModeKeyBindings': remappingSchema(nls.localize('vim.visualModeKeyBindings', "Recursive key remappings in Visual modes.")),
	'vim.visualModeKeyBindingsNonRecursive': remappingSchema(nls.localize('vim.visualModeKeyBindingsNonRecursive', "Non-recursive key remappings in Visual modes.")),
	'vim.operatorPendingModeKeyBindings': remappingSchema(nls.localize('vim.operatorPendingModeKeyBindings', "Recursive key remappings in Operator-pending mode.")),
	'vim.operatorPendingModeKeyBindingsNonRecursive': remappingSchema(nls.localize('vim.operatorPendingModeKeyBindingsNonRecursive', "Non-recursive key remappings in Operator-pending mode.")),
	'vim.commandLineModeKeyBindings': remappingSchema(nls.localize('vim.commandLineModeKeyBindings', "Recursive key remappings in the ':' command line and '/' search prompts.")),
	'vim.commandLineModeKeyBindingsNonRecursive': remappingSchema(nls.localize('vim.commandLineModeKeyBindingsNonRecursive', "Non-recursive key remappings in the ':' command line and '/' search prompts.")),
};

function vimcodeConfigurationProperties(): Record<string, IConfigurationPropertySchema> {
	return Object.fromEntries(Object.entries(vimConfigurationProperties).map(([key, schema]) => [key.replace(/^vim\./, 'vimcode.'), schema]));
}

export function readCompatibilityConfigValue(configurationService: IConfigurationService, key: string): unknown {
	const vimcodeValue = readConfiguredConfigValue(configurationService, `vimcode.${key}`);
	return vimcodeValue !== undefined ? vimcodeValue : configurationService.getValue<unknown>(`vim.${key}`);
}

/**
 * Return a configuration value only when it was explicitly set outside the
 * schema default. This lets vimcode.* intentionally override vim.* while
 * avoiding the registered vimcode.* defaults accidentally shadowing a user's
 * vim.* settings.
 */
function readConfiguredConfigValue(configurationService: IConfigurationService, key: string): unknown {
	const inspected = configurationService.inspect<unknown>(key);
	if (
		inspected.applicationValue === undefined
		&& inspected.userValue === undefined
		&& inspected.userLocalValue === undefined
		&& inspected.userRemoteValue === undefined
		&& inspected.workspaceValue === undefined
		&& inspected.workspaceFolderValue === undefined
		&& inspected.memoryValue === undefined
		&& inspected.policyValue === undefined
	) {
		return undefined;
	}
	return inspected.value;
}

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'vim',
	title: nls.localize('vim.configuration.title', "Vim"),
	type: 'object',
	properties: {
		...vimConfigurationProperties,
		...vimcodeConfigurationProperties(),
	},
});

// Same command id and title as VSCodeVim's `toggleVim` so muscle memory and
// existing keybindings carry over.
class ToggleVimAction extends Action2 {
	static readonly ID = 'toggleVim';

	constructor() {
		super({
			id: ToggleVimAction.ID,
			title: nls.localize2('vim.toggleVim', "Toggle Vim Mode"),
			category: nls.localize2('vim.category', "Vim"),
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		const enabled = readCompatibilityConfigValue(configurationService, 'enabled') === true;
		return configurationService.updateValue('vimcode.enabled', !enabled, ConfigurationTarget.USER);
	}
}

registerAction2(ToggleVimAction);

class VimContribution extends VimController implements IEditorContribution {
	constructor(
		editor: ICodeEditor,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IClipboardService clipboardService: IClipboardService,
		@ICommandService commandService: ICommandService,
		@IConfigurationService configurationService: IConfigurationService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IExtensionManagementService extensionManagementService: IExtensionManagementService,
		@IGlobalExtensionEnablementService extensionEnablementService: IGlobalExtensionEnablementService,
		@INotificationService notificationService: INotificationService,
		@ILogService logService: ILogService,
		@ICodeEditorService codeEditorService: ICodeEditorService,
		@ILanguageConfigurationService languageConfigurationService: ILanguageConfigurationService
	) {
		super(editor, contextKeyService, clipboardService, commandService, configurationService, keybindingService, extensionManagementService, extensionEnablementService, notificationService, logService, codeEditorService, languageConfigurationService);
	}
}

registerEditorContribution(VimController.ID, VimContribution, EditorContributionInstantiation.Eager);
