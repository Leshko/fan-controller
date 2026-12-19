import * as child_process from 'child_process';
import { cmds } from './abstractions/cmd';
import * as mqtt from 'mqtt';
import { topics } from './abstractions/topics';


console.info('Fan Controller');
 

main();

/**
 * Main function for the app
 */
function main() {
    const client  = mqtt.connect('mqtt://192.168.86.113', {clientId:"mqttjs01"})
    client.on('connect', () => {
        client.subscribe([
            topics.fanStop, 
            topics.fanSpeed,
            topics.light
        ], () => {
            console.log(`Subscribe to topics`)
        })
    });

    client.on('message', (topic: topics, payload: string) => {
        console.info('Message Received: ', topic, payload.toString());
        switch(topic) {
            case topics.fanStop:
                exeCmdAsync(cmds.fanOff);
                break;
            case topics.fanSpeed:
                switch(payload.toString()) {
                    case 'low':
                        exeCmdAsync(cmds.fanLow);
                        break;
                    case 'medium':
                        exeCmdAsync(cmds.fanMed);
                        break;
                    case 'high':
                        exeCmdAsync(cmds.fanHigh);
                        break;
                    default:
                        console.error('Unkown fan cmd: ', payload.toString());
                }
                break;
            case topics.light:
                exeCmdAsync(cmds.lightToggle);
                break;
            default:
                console.info('Unknown topic');
        }
    });
}

/**
 * Execute given command
 * @param cmd Fan command
 */
function exeCmdAsync(cmd: cmds): Promise<void> {
    const cmdBase = '../rpitx/sendook -f 303941000 -0 333 -1 333 -r 4 -p 10000 ';

    return new Promise((resolve) => {
        child_process.exec(cmdBase + cmd, (err, output) => {
            if (err) {
                console.error('ERROR: ', err);
                resolve();
            }
            console.info(output);
            resolve();
        });
    });
}
