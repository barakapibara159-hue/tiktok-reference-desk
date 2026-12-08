"""Curation persistence boundaries, without media downloads or model calls."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('curation_service_bridge', Path(__file__).resolve().parents[1] / 'bridge/server.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

def item():
    return {'id':'7678882894642810133','url':'https://www.tiktok.com/@fixture/video/7678882894642810133',
            'author':{'id':'12345','uniqueId':'fixture'},'description':'Sample caption','favorite':True,'category':'我的分类'}

def classification(label='知识科普'):
    return {'label':label,'reason':'讲解内容','basis':['metadata'],'status':'classified','updatedAt':'x','jobId':'a'*24}

class CurationServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.lib = bridge.Library(self.temp.name)
        self.lib.save_items([item()])
        self.lib.save_author({**item()['author'],'favorite':True,'category':'自己的达人分类'})

    def tearDown(self):
        self.lib.db.close()
        self.temp.cleanup()

    def test_generated_fields_survive_stale_capture_and_do_not_overwrite_manual_category(self):
        value=item();self.assertTrue(self.lib.set_ai_category('items',value['id'],classification(),expected_id=value['id']))
        document={'version':1,'itemId':value['id'],'caption':{'text':'本地已提取'}}
        self.lib.patch_item(value['id'],{'copywriting':document},internal=True)
        self.lib.save_items([{**value,'aiCategory':classification('旧浏览器不能覆盖'),'copywriting':{'fake':True}}])
        stored=self.lib.entries('items')[0]
        self.assertEqual(stored['category'],'我的分类')
        self.assertEqual(stored['aiCategory']['label'],'知识科普')
        self.assertEqual(stored['copywriting'],document)

    def test_author_ai_category_survives_handle_only_capture(self):
        self.assertTrue(self.lib.set_ai_category('authors','fixture',classification(),expected_id='12345'))
        self.lib.save_author({'id':'fixture','uniqueId':'fixture','nickname':'New nickname','aiCategory':classification('Forged')})
        stored=self.lib.entries('authors')[0]
        self.assertEqual(stored['id'],'12345');self.assertEqual(stored['aiCategory']['label'],'知识科普')
        self.assertEqual(stored['category'],'自己的达人分类')

    def test_unfavorited_removed_or_reassigned_account_cannot_receive_late_result(self):
        self.lib.patch_author('fixture',{'favorite':False})
        self.assertFalse(self.lib.set_ai_category('authors','fixture',classification(),expected_id='12345'))
        self.lib.patch_author('fixture',{'favorite':True})
        self.assertFalse(self.lib.set_ai_category('authors','fixture',classification(),expected_id='99999'))
        self.assertFalse(self.lib.set_ai_category('authors','absent',classification()))
        self.assertNotIn('aiCategory',self.lib.entries('authors')[0])

    def test_public_patch_cannot_forge_ai_results(self):
        self.lib.patch_item(item()['id'],{'aiCategory':classification(),'copywriting':{'fake':True}})
        self.assertNotIn('aiCategory',self.lib.entries('items')[0])
        self.assertNotIn('copywriting',self.lib.entries('items')[0])

    def test_handle_id_migration_rejects_late_atomic_classification_write(self):
        self.lib.save_author({'id':'legacy','uniqueId':'legacy','favorite':True,'category':'保留原类'})
        self.lib.save_author({'id':'987654321','uniqueId':'legacy'})
        self.assertFalse(self.lib.set_ai_category('authors','legacy',classification(),expected_id='legacy'))
        stored=next(a for a in self.lib.entries('authors') if a['uniqueId']=='legacy')
        self.assertEqual(stored['category'],'保留原类');self.assertNotIn('aiCategory',stored)
        self.assertTrue(self.lib.set_ai_category('authors','legacy',classification(),expected_id='987654321'))

    def test_copywriting_enqueue_deduplicates_and_keeps_curation(self):
        service=bridge.Service(self.lib,'t'*64,start_worker=False)
        raw={**item(),'favorite':False,'category':'stale'}
        first=service.enqueue({'type':'copywriting','items':[raw]})
        second=service.enqueue({'type':'copywriting','items':[raw]})
        self.assertEqual(first[0]['id'],second[0]['id'])
        self.assertTrue(self.lib.entries('items')[0]['favorite'])
        self.assertEqual(self.lib.entries('items')[0]['category'],'我的分类')
        stopped=service.cancel_research(first[0]['id'])
        self.assertEqual(stopped['status'],'error')

    def test_execute_routes_both_features_without_entering_download_path(self):
        service=bridge.Service(self.lib,'t'*64,start_worker=False)
        for kind,module in [('classify','curation'),('copywriting','copywriting')]:
            with patch.object(bridge,'load_feature') as loader,patch.object(service,'download') as download:
                loader.return_value.execute.return_value={'message':'done'}
                self.assertEqual(service.execute({'id':'f'*24,'type':kind}),{'message':'done'})
                loader.assert_called_once_with(module);download.assert_not_called()

if __name__=='__main__':unittest.main()
