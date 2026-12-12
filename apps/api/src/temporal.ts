import { Client, Connection } from '@temporalio/client';

let client: Client | undefined;

/** One shared Temporal client for the whole API process. */
export async function getTemporal(): Promise<Client> {
  if (!client) {
    const connection = await Connection.connect({ address: process.env.TEMPORAL_ADDRESS ?? 'localhost:7233' });
    client = new Client({ connection, namespace: 'default' });
  }
  return client;
}
