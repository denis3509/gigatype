// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const RESPONSE_LIMIT = 512;

function call(start, finish) {
    return new Promise((resolve, reject) => {
        start((source, result) => {
            try {
                resolve(source[finish](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

export async function sendCommand(command, cancellable) {
    const priority = GLib.PRIORITY_DEFAULT;
    let deadline = GLib.timeout_add(priority, 1500, () => {
        deadline = 0;
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    let connection;
    try {
        const client = new Gio.SocketClient();
        const address = new Gio.UnixSocketAddress({
            path: GLib.build_filenamev([GLib.get_user_runtime_dir(), 'gigatype.sock']),
        });
        connection = await call(callback => client.connect_async(address, cancellable, callback), 'connect_finish');
        const output = connection.get_output_stream();
        const request = new TextEncoder().encode(`${command}\n`);
        await call(callback => output.write_all_async(request, priority, cancellable, callback), 'write_all_finish');

        const input = connection.get_input_stream();
        const response = new Uint8Array(RESPONSE_LIMIT);
        let length = 0;
        while (length < response.length) {
            const bytes = await call(
                callback => input.read_bytes_async(response.length - length, priority, cancellable, callback),
                'read_bytes_finish');
            if (!bytes.get_size())
                break;
            const chunk = bytes.get_data();
            const newline = chunk.indexOf(10);
            if (newline >= 0) {
                response.set(chunk.subarray(0, newline), length);
                return new TextDecoder().decode(response.subarray(0, length + newline));
            }
            response.set(chunk, length);
            length += chunk.length;
        }
        throw new Error('Incomplete response from GigaType');
    } finally {
        if (deadline)
            GLib.Source.remove(deadline);
        if (connection) {
            connection.close_async(priority, null, (source, result) => {
                try { source.close_finish(result); } catch (_error) { /* Already closed. */ }
            });
        }
    }
}
