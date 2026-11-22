// Loaded on the first edit. The source reader and inference worker do not need the editor.
import {Schema,EditorState,TextSelection,EditorView,Plugin,Decoration,DecorationSet,baseKeymap,keymap,history,undo,redo,undoDepth,redoDepth,tableNodes,tableEditing,goToNextCell} from '../../assets/prosemirror.mjs';
import {tableText} from './document-sources.mjs';

const paragraph={content:'text*',toDOM:()=>['p',0],parseDOM:[{tag:'p'}]};
const nodes={paragraph,text:{}};
const prose=new Schema({nodes:{doc:{content:'paragraph+'},...nodes}});
const grid=new Schema({nodes:{doc:{content:'table'},...nodes,...tableNodes({cellContent:'paragraph+'})}});

export function mountEditor(host,source,{onChange,onSave,row=0,column=0,selectCell=false}){
  const schema=source.separator?grid:prose;
  const lines=text=>text.split(/\r\n|[\r\n]/).map(s=>schema.node('paragraph',null,s?schema.text(s):null));
  const content=source.separator
    ?schema.node('table',null,source.records.map((r,i)=>schema.node('table_row',null,
        r.cells.map(s=>schema.node(i?'table_cell':'table_header',null,lines(s))))))
    :lines(source.text);
  const doc=schema.node('doc',null,content);
  const shortcuts={'Mod-z':undo,'Shift-Mod-z':redo,'Mod-y':redo,'Mod-s':()=>{onSave();return true;}};
  if(source.separator)Object.assign(shortcuts,{Tab:goToNextCell(1),'Shift-Tab':goToNextCell(-1)});
  const plugins=[history(),keymap(shortcuts),keymap(baseKeymap)];
  if(source.separator)plugins.push(tableEditing(),new Plugin({props:{
    decorations({selection,doc}){
      const {$from}=selection;
      for(let d=$from.depth;d>0;d--){
        const role=$from.node(d).type.spec.tableRole;
        if(role==='cell'||role==='header_cell'){
          return DecorationSet.create(doc,[Decoration.node($from.before(d),$from.after(d),{class:'active-cell'})]);
        }
      }
    }
  }}));
  const view=new EditorView(host,{
    state:EditorState.create({doc,plugins}),
    attributes:{role:'textbox','aria-label':'Edit '+source.name,'aria-multiline':'true',spellcheck:'false',autocapitalize:'off'},
    dispatchTransaction(tr){
      const state=this.state.apply(tr);
      this.updateState(state);
      onChange(!doc.eq(state.doc),undoDepth(state)>0,redoDepth(state)>0);
    }
  });
  const first=source.separator?view.dom.querySelectorAll('tr')[row]?.cells[column]?.querySelector('p'):view.dom.children[row];
  if(first){
    const start=view.posAtDOM(first,0);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc,start,start+(selectCell?first.textContent.length:0))).scrollIntoView());
  }
  view.focus();
  const lineBreak=source.text.match(/\r\n|[\r\n]/)?.[0]??'\n';
  return {
    destroy:()=>view.destroy(),
    undo(){undo(view.state,view.dispatch);view.focus();},
    redo(){redo(view.state,view.dispatch);view.focus();},
    value(){
      const root=view.state.doc;
      if(!source.separator)return root.content.content.map(p=>p.textContent).join(lineBreak);
      const matrix=root.firstChild.content.content.map(r=>r.content.content.map(c=>{
        if(c.attrs.colspan!==1||c.attrs.rowspan!==1)throw Error('Unmerge pasted cells before saving this table.');
        return c.content.content.map(p=>p.textContent).join('\n');
      }));
      return tableText(matrix,source.separator,lineBreak)+(/[\r\n]$/.test(source.text)?lineBreak:'');
    }
  };
}
