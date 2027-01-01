/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {handleDirectorySettingsClicks} from './registry-directory-settings.js';
import {handleRegistryTagClicks, handleRegistryVideoClicks} from './registry-events-board.js';
import {handleBoardClicks, handleRegistryStructureClicks, handleRegistryTagClicks2, handleSettingsBoardClicks} from './registry-events-folder.js';
import {handleAssetRenameClicks, handleLocalCanvasClicks, handleProjectDirectoryClicks, handleUploadLocalClicks} from './registry-events-group.js';
import {handleLocalUploadClicks, handlePromptEditClicks, handlePromptNewClicks, handleWorkflowOrganizeClicks} from './registry-events-selection.js';
import {handleCanvasAssetClicks, handleRegistryBoardClicks2, handleRegistryOpenClicks, handleRegistryStructureClicks2} from './registry-events-structure.js';
import {handleEditWorkflowClicks, handleLocalSettingsClicks, handleOrganizeAssetClicks, handleProjectDirectoryClicks2} from './registry-events-tree.js';
import {handleRegistryBoardClicks, handleRegistryClicks} from './registry-events.js';
import {handlePreviewUploadClicks} from './registry-filters-detail.js';
import {handleRegistryFontClicks} from './registry-filters-font.js';
import {setStatus} from './registry-filters-tree.js';
import {handlePreviewSettingsClicks} from './registry-grid-structure.js';
import {handleBoardFolderClicks2} from './registry-grid-tree.js';
import {handleRegistryGovernanceClicks} from './registry-render.js';
import {root} from './registry-session.js';
import {handleInboxRackClicks, handleRegistryTreeClicks} from './registry-tree-query.js';
import {handleBoardFolderClicks} from './registry-tree-rack.js';

async function handleClick(event){
    const target = event.target;
    const parts = [
        handleRegistryGovernanceClicks, handleDirectorySettingsClicks, handleRegistryStructureClicks, handleRegistryBoardClicks,
        handlePreviewSettingsClicks, handleSettingsBoardClicks, handleBoardClicks, handleBoardFolderClicks,
        handleBoardFolderClicks2, handleRegistryBoardClicks2, handleRegistryClicks, handleRegistryFontClicks,
        handleRegistryOpenClicks, handleRegistryTagClicks, handleRegistryTreeClicks, handleInboxRackClicks,
        handleRegistryTagClicks2, handleRegistryStructureClicks2, handleRegistryVideoClicks, handleProjectDirectoryClicks,
        handleProjectDirectoryClicks2, handleLocalCanvasClicks, handlePreviewUploadClicks, handleUploadLocalClicks,
        handleLocalSettingsClicks, handleCanvasAssetClicks, handleLocalUploadClicks, handleWorkflowOrganizeClicks,
        handleEditWorkflowClicks, handleOrganizeAssetClicks, handleAssetRenameClicks, handlePromptEditClicks,
        handlePromptNewClicks,
    ];
    for (const part of parts) {
        const result = part(event, target);
        if (result !== false) {
            if (result && typeof result.then === 'function') await result;
            return;
        }
    }
}
root.addEventListener('click', event => {
    handleClick(event).catch(err => setStatus(err.message || '操作失败'));
});

export { handleClick };
