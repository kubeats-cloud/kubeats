import { beforeEach,describe,expect,it,vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  gate:vi.fn(),insert:vi.fn(),deleteRow:vi.fn(),eq:vi.fn(),revalidate:vi.fn(),logError:vi.fn(),
}));
vi.mock('@/lib/admin',() => ({requireAdmin:mocks.gate}));
vi.mock('next/cache',() => ({revalidatePath:mocks.revalidate}));
vi.mock('@/lib/errors',() => ({logError:mocks.logError,toFriendlyMessage:() => 'Request failed'}));
import { addTargetStatus, deleteTargetStatus } from '@/lib/target-status-actions';

const add = (name:string) => {const form=new FormData();form.set('name',name);return addTargetStatus({error:null,fieldErrors:{}},form);};
describe('target-status validation feedback',() => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.deleteRow.mockReturnValue({eq:mocks.eq});
    mocks.gate.mockResolvedValue({
      ok:true,supabase:{from:() => ({insert:mocks.insert,delete:mocks.deleteRow})},
    });
    mocks.insert.mockResolvedValue({error:null});
    mocks.eq.mockResolvedValue({error:null});
  });
  it('rejects whitespace before an insert',async () => {
    expect((await add('   ')).error).toBe('A status name is required.');
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it('maps the database case-insensitive uniqueness violation to a clear message',async () => {
    mocks.insert.mockResolvedValue({error:{code:'23505'}});
    expect((await add('synthetic status')).error).toBe('A target status with that name already exists.');
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it('trims a valid saved name and refreshes Targets',async () => {
    expect((await add('  Synthetic Status  ')).ok).toBe(true);
    // campus_id is new (migration 0066): a form that sends no campus_id at
    // all (this test's FormData only sets `name`) means every campus, same
    // as an explicit "".
    expect(mocks.insert).toHaveBeenCalledWith({name:'Synthetic Status', campus_id: null});
    expect(mocks.revalidate).toHaveBeenCalledWith('/targets');
  });
  it('does not insert for a non-admin',async () => {
    mocks.gate.mockResolvedValue({ok:false,error:'Forbidden'});
    expect((await add('Synthetic Status')).error).toBe('Forbidden');
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});

describe('deleteTargetStatus',() => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.deleteRow.mockReturnValue({eq:mocks.eq});
    mocks.gate.mockResolvedValue({
      ok:true,supabase:{from:() => ({delete:mocks.deleteRow})},
    });
    mocks.eq.mockResolvedValue({error:null});
  });
  it('rejects a blank name before attempting the delete',async () => {
    expect((await deleteTargetStatus('   ')).error).toBe('A status name is required.');
    expect(mocks.deleteRow).not.toHaveBeenCalled();
  });
  it('requires an admin before attempting the delete',async () => {
    mocks.gate.mockResolvedValue({ok:false,error:'Forbidden'});
    expect((await deleteTargetStatus('Synthetic Status')).error).toBe('Forbidden');
    expect(mocks.deleteRow).not.toHaveBeenCalled();
  });
  it('maps a saved-value FK refusal to the required message',async () => {
    mocks.eq.mockResolvedValue({error:{code:'23503',message:'still referenced'}});
    expect((await deleteTargetStatus('Synthetic Status')).error).toBe(
      'This target status has saved weekly values and cannot be deleted.',
    );
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it('deletes by exact validated name and refreshes both admin placements',async () => {
    const result=await deleteTargetStatus('  Synthetic Status  ');
    expect(result).toMatchObject({ok:true,error:null,message:'Deleted “Synthetic Status”.'});
    expect(mocks.eq).toHaveBeenCalledWith('name','Synthetic Status');
    expect(mocks.revalidate).toHaveBeenCalledWith('/targets');
    expect(mocks.revalidate).toHaveBeenCalledWith('/settings');
  });
  it('logs and returns a generic retry message for another database error',async () => {
    mocks.eq.mockResolvedValue({error:{code:'XX000',message:'database failure'}});
    expect((await deleteTargetStatus('Synthetic Status')).error).toBe(
      'We could not delete that target status. Please try again.',
    );
    expect(mocks.logError).toHaveBeenCalledWith(
      'target-statuses:delete',expect.objectContaining({code:'XX000'}),
    );
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});
