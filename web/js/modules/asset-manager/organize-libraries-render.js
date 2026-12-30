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

import { activeAssetCategory, activeAssetCategoryId, activeAssetLibrary, activeAssetLibraryId, apiJsonResponse, assetLibraries, assetLibrary, pendingTreeDelete, render, requireExpectedVersion, selectedAssetIds, setActiveAssetCategoryId, setActiveAssetClassFilter, setActiveAssetLibraryId, setAssetLibrary, setAssetTreeEdit, setPendingTreeDelete, setSelectedAssetId, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';

async function renameAssetLibrary(){
    const lib = activeAssetLibrary();
    const name = window.prompt('资产库名称', lib?.name || '');
    if(!lib || !String(name || '').trim()) return;
    const data = await apiJsonResponse(assetManagerApi.renameAssetLibrary(lib.id, {name, expected_version:requireExpectedVersion(lib.version, '素材库')}));
    setAssetLibrary(data.library || assetLibrary);
    render();
}

async function deleteAssetLibrary(){
    const lib = activeAssetLibrary();
    if(!lib) return;
    const key = `asset-lib:${lib.id}`;
    if(pendingTreeDelete !== key){
        setPendingTreeDelete(key);
        setAssetTreeEdit(null);
        render();
        setStatus('再次点击确认删除资产库');
        return;
    }
    const data = await apiJsonResponse(assetManagerApi.deleteAssetLibrary(lib.id, requireExpectedVersion(lib.version, '素材库')));
    setAssetLibrary(data.library || assetLibrary);
    setActiveAssetLibraryId(assetLibrary.active_library_id || assetLibraries()[0]?.id || '');
    setActiveAssetCategoryId('');
    setActiveAssetClassFilter('');
    setSelectedAssetId('');
    selectedAssetIds.clear();
    setPendingTreeDelete('');
    render();
}

async function createAssetCategory(){
    const name = window.prompt('分组名称', '新分组');
    if(!String(name || '').trim()) return;
    const data = await apiJsonResponse(assetManagerApi.createAssetLibraryCategory({library_id:activeAssetLibraryId, name, type:'image', expected_version:requireExpectedVersion(activeAssetLibrary()?.version, '素材库')}));
    setAssetLibrary(data.library || assetLibrary);
    setActiveAssetCategoryId(data.category?.id || activeAssetCategoryId);
    setActiveAssetClassFilter('');
    setSelectedAssetId('');
    render();
}

async function renameAssetCategory(){
    const cat = activeAssetCategory();
    const name = window.prompt('分组名称', cat?.name || '');
    if(!cat || !String(name || '').trim()) return;
    const data = await apiJsonResponse(assetManagerApi.renameAssetLibraryCategory(cat.id, {name, library_id:activeAssetLibraryId, expected_version:requireExpectedVersion(cat.version, '素材分类')}));
    setAssetLibrary(data.library || assetLibrary);
    render();
}

async function deleteAssetCategory(){
    const cat = activeAssetCategory();
    if(!cat) return;
    const key = `asset-cat:${activeAssetLibraryId}:${cat.id}`;
    if(pendingTreeDelete !== key){
        setPendingTreeDelete(key);
        setAssetTreeEdit(null);
        render();
        setStatus('再次点击确认删除分组');
        return;
    }
    const data = await apiJsonResponse(assetManagerApi.deleteAssetLibraryCategory(cat.id, {libraryId:activeAssetLibraryId, expectedVersion:requireExpectedVersion(cat.version, '素材分类')}));
    setAssetLibrary(data.library || assetLibrary);
    setActiveAssetCategoryId('');
    setActiveAssetClassFilter('');
    setSelectedAssetId('');
    selectedAssetIds.clear();
    setPendingTreeDelete('');
    render();
}

function closeCreateLibraryModal(){}

export { renameAssetLibrary, deleteAssetLibrary, createAssetCategory, renameAssetCategory, deleteAssetCategory, closeCreateLibraryModal };
